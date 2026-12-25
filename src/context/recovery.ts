// What Forge does when the agent's own tests fail. Pure functions and one small state machine, no VS Code, so the rules
// are the same for every model and can be tested on recorded test output.
//
// Words used here:
//   attempt  one round of "save an edit, then run the tests". Runs before the first edit are not attempts.
//   check    the failing test run that opened the fix. Only that run turning green closes it.
//   doubt    a reason why a green run does not prove the fix (fewer tests ran, a test was skipped, ...).

/** Failed attempts allowed for one fix. After the last one Forge accepts no more edits or commands in the request. */
export const ATTEMPT_LIMIT = 3;
/** A diagnosis shorter than this ("fix it") says nothing. */
export const DIAGNOSIS_CHARACTERS = 15;

// ---------------------------------------------------------------- reading a command

interface Part { text: string; next: string }

/** Splits a shell line at its top-level operators (; && || | & and line breaks); quotes, (...) and here-documents stay whole. */
function splitCommand(command: string): Part[] {
  const parts: Part[] = [];
  let text = '', quote = '', depth = 0;
  for (let index = 0; index < command.length; index++) {
    const char = command[index] ?? '';
    const two = command.slice(index, index + 2);
    if (char === '\\' && quote !== "'") { text += two === '\\\n' ? ' ' : two; index++; continue; }
    if (quote) { text += char; if (char === quote) quote = ''; continue; }
    if (char === '"' || char === "'" || char === '`') { quote = char; text += char; continue; }
    if (two === '<<') { text += command.slice(index); break; }
    if (char === '(') depth++;
    if (char === ')') depth--;
    const redirect = char === '&' && (/[<>]\s*$/u.test(text) || command[index + 1] === '>'); // 2>&1 and &>file
    if (depth > 0 || redirect || !/[;&|\n]/u.test(char)) { text += char; continue; }
    const operator = ['&&', '||', '|&'].includes(two) ? two : char;
    parts.push({ text: text.trim(), next: operator });
    text = ''; index += operator.length - 1;
  }
  parts.push({ text: text.trim(), next: '' });
  return parts.filter(part => part.text);
}

const splitWords = (text: string) => (text.match(/(?:[^\s"']+|"(?:\\.|[^"])*"|'[^']*')+/gu) ?? []).map(word => word.replace(/^(["'])([\s\S]*)\1$/u, '$2'));
const programName = (word = '') => (word.split(/[\\/]/u).pop() ?? word).replace(/\.(?:exe|cmd|bat)$/iu, '');

/** unittest takes "tests/test_a.py" and "tests.test_a" for the same tests. */
const asModule = (word: string) => word.endsWith('.py') ? word.slice(0, -3).replace(/^\.\//u, '').replace(/\//gu, '.') : word;

/** The words of a test run with the interpreter named plainly ("python -m unittest tests"), or undefined for any other command. */
function testWords(text: string): string[] | undefined {
  let words = splitWords(text);
  for (;;) { // VAR=value and wrappers such as "timeout 60" or "uv run" come before the real program
    const program = programName(words[0]);
    if (/^\w+=/u.test(words[0] ?? '') || /^(?:env|time|command|exec|nice|npx|bunx)$/u.test(program)) { words = words.slice(1); while (words[0]?.startsWith('-')) words = words.slice(1); }
    else if (program === 'timeout') { words = words.slice(1); while (words[0]?.startsWith('-')) words = words.slice(1); words = words.slice(1); }
    else if ((/^(?:uv|poetry|pipenv|hatch|pdm)$/u.test(program) && words[1] === 'run') || (/^(?:bundle|pnpm|npm|yarn)$/u.test(program) && words[1] === 'exec')) words = words.slice(2);
    else if (program === 'coverage' && words[1] === 'run') words = ['python', ...words.slice(2)];
    else break;
  }
  if (words.some(word => /^(?:--version|--help|-h|--collect-only|--co|--listTests)$/u.test(word))) return undefined;
  const [, ...rest] = words;
  const program = programName(words[0]);
  if (/^(?:pytest|py\.test)$/u.test(program)) return ['pytest', ...rest];
  if (/^(?:jest|vitest|mocha|ava|tox|nox|nosetests|rspec|phpunit|ctest)$/u.test(program)) return [program, ...rest];
  if (/^(?:python[\d.]*|pypy[\d.]*|py)$/u.test(program)) {
    const module = rest.indexOf('-m') + 1;
    if (module > 0) return rest[module] === 'pytest' ? ['pytest', ...rest.slice(module + 1)] : /^(?:unittest|nose2?|doctest)$/u.test(rest[module] ?? '') ? ['python', '-m', ...rest.slice(module).map(asModule)] : undefined;
    const script = rest.find(word => !word.startsWith('-'));
    return script && (isTestFile(script) || (programName(script) === 'manage.py' && rest.includes('test'))) ? ['python', ...rest] : undefined;
  }
  if (/^(?:node|ruby|bash|sh|Rscript)$/u.test(program)) {
    const script = rest.find(word => !word.startsWith('-'));
    return (program === 'node' && rest.includes('--test')) || (script !== undefined && isTestFile(script)) ? [program, ...rest] : undefined;
  }
  if (/^(?:npm|pnpm|yarn|bun|deno)$/u.test(program)) {
    const script = rest.find(word => !word.startsWith('-') && word !== 'run');
    return script && /^(?:t|tst|test|test:.*|.*:test)$/u.test(script) ? [program, ...rest.filter(word => word !== 'run')] : undefined;
  }
  if (/^(?:go|cargo|dotnet|swift|mix|mvnw?|gradlew?|make|just|rake)$/u.test(program)) return rest.some(word => /^(?:tests?|check|verify|nextest)$/u.test(word)) ? [program.replace(/w$/u, ''), ...rest] : undefined;
  return undefined;
}

/** Flags that change what is printed, not what is tested. */
const PRINT_FLAG = /^(?:-v+|-q+|-s|-x|-b|-f|--verbose|--quiet|--buffer|--failfast|--exitfirst|--no-header|--tb=\S+|--color=\S+|--test-reporter=\S+|-r[A-Za-z]+|\d?>&\d|\d?>\S*)$/u;
/** Runs of a whole suite: they also cover a narrower run that failed before. */
const WHOLE_SUITE = /^(?:python -m unittest(?: discover)?|pytest|node --test|(?:npm|pnpm|yarn|bun) test|jest|vitest(?: run)?|mocha|go test \.\/\.\.\.|cargo test|mvn test|gradle test|make test)$/u;

/** The files and folders a pytest run is given, and whether it runs all of their tests (no -k, -m or ::name). */
interface Scope { paths: string[]; all: boolean }
function pytestScope(words: string[]): Scope | undefined {
  if (words[0] !== 'pytest') return undefined;
  const scope: Scope = { paths: [], all: true };
  for (let index = 1; index < words.length; index++) {
    const [path = '', name] = (words[index] ?? '').split('::', 2);
    if (path.startsWith('-') || name !== undefined) scope.all = false;
    if (/^-[km]$/u.test(path)) index++; // the next word is its value
    else if (!path.startsWith('-')) scope.paths.push(path.replace(/^\.\//u, '').replace(/\/$/u, ''));
  }
  return scope;
}
/** A run of a file covers a run of one test in it, and "pytest tests" covers "pytest": in a real project agents mix them. Callers also compare how many tests ran. */
function covers(run: Scope | undefined, failed: Scope | undefined): boolean {
  if (!run?.all || !failed) return false;
  if (!run.paths.length) return true;
  if (!failed.paths.length) return run.paths.every(path => /^\w+$/u.test(path)); // the whole suite failed: only top-level folders can hold as much
  return failed.paths.every(path => run.paths.some(folder => path === folder || path.startsWith(`${folder}/`)));
}

export interface TestCommand {
  /** The test run in a comparable form: "python3 -m unittest -v" and "python -m unittest" are the same check. */
  key: string;
  /** The test part as written, without what surrounds it. */
  plain: string;
  /** Runs the whole suite, not a chosen file or test. */
  whole: boolean;
  /** For pytest: which files and folders. */
  scope?: Scope;
  /** Set when the shell would report another program's exit code, so failing tests would look like a pass. */
  hidden?: string;
}

/** Recognises a command that runs tests. Undefined for everything else, including a mention such as "pip install pytest". */
export function testCommand(command: string): TestCommand | undefined {
  const parts = splitCommand(command.trim());
  for (const [index, part] of parts.entries()) {
    const inner = /^(?:bash|sh|zsh)\s+-l?c\s+(["'])([\s\S]*)\1$/u.exec(part.text)?.[2] ?? /^[({]([\s\S]*)[)}]$/u.exec(part.text)?.[1];
    const nested = inner === undefined ? undefined : testCommand(inner);
    const words = inner === undefined ? testWords(part.text.replace(/^!\s*/u, '')) : undefined;
    if (!nested && !words) continue;
    const later = parts.slice(index).map((item, offset) => ({ operator: item.next, followed: index + offset + 1 < parts.length }));
    const piped = later[0]?.operator.startsWith('|') === true && later[0].operator !== '||' && !parts.slice(0, index).some(item => /\bpipefail\b/u.test(item.text));
    const hidden = nested?.hidden ?? (piped ? 'after a pipe the shell reports the exit code of the last program, not of the tests'
      : later.some(item => item.operator === '||') ? 'after || the command ends with the exit code of what follows, not of the tests'
      : later.some(item => item.operator === '&') ? 'a background run returns before the tests finish'
      : later.some(item => (item.operator === ';' || item.operator === '\n') && item.followed) ? 'the shell reports the exit code of the last command, not of the tests'
      : part.text.startsWith('!') ? 'the ! turns the exit code of the tests around' : undefined);
    // "cd app && pytest" and "cd api && pytest" are different checks.
    const moved = parts.slice(0, index).filter(item => /^cd\s/u.test(item.text)).map(item => `${item.text} && `).join('');
    const kept = (words ?? []).filter(word => !PRINT_FLAG.test(word)), own = kept.join(' ');
    const scope = nested?.scope ?? pytestScope(kept);
    return { ...(scope ? { scope } : {}), key: moved + (nested?.key ?? own), plain: moved + (nested?.plain ?? part.text.replace(/^!\s*/u, '').replace(/\s*\d?>&\d\s*$/u, '')), whole: nested?.whole ?? WHOLE_SUITE.test(own), ...(hidden ? { hidden } : {}) };
  }
  return undefined;
}

/** The test run the user names in the request ("Make `pytest` pass"): it decides when the work is done. */
export function askedTests(request: string): (TestCommand & { command: string }) | undefined {
  for (const [, text = ''] of request.matchAll(/`([^`\n]+)`/gu)) { const test = testCommand(text); if (test && !test.hidden) return { ...test, command: text.trim() }; }
  return undefined;
}

/** Why Forge does not run a test command as written, or undefined when its exit code tells the truth. */
export function hiddenResult(command: string): string | undefined {
  const test = testCommand(command);
  return test?.hidden ? `Not run, because failing tests could look like a pass: ${test.hidden}. Run the tests by themselves: ${test.plain}. Forge already shortens long output and keeps its start and end.` : undefined;
}

// ---------------------------------------------------------------- reading the output of a test run

export interface TestReport {
  /** Tests that really ran: skipped ones are not counted. Missing when the runner does not say (go test without -v). */
  ran?: number;
  failed: number;
  skipped: number;
  /** Names of the failing tests, at most 20. */
  failing: string[];
  /** The first error, for example "AssertionError: 253 != 254". */
  error?: string;
  /** The values the failing assertions compare, for example 253 and 254. */
  values: string[];
}

interface Totals { ran?: number; failed: number; skipped: number }
interface Runner { totals: (text: string) => Totals | undefined; failing: RegExp; error: RegExp }

/** Adds up every "<number> <label>" in a line of totals. */
const count = (text: string, label: string) => [...text.matchAll(new RegExp(`(\\d+) (?:${label})\\b`, 'gu'))].reduce((sum, match) => sum + Number(match[1]), 0);
const labelled = (text: string, label: string) => Number(new RegExp(`(?:^|, )${label}=(\\d+)`, 'u').exec(text)?.[1] ?? 0);
/** One set of totals per matching line, added together: a command can run a suite more than once. */
const sum = (text: string, line: RegExp, read: (match: RegExpMatchArray) => Totals): Totals | undefined => {
  const all = [...text.matchAll(line)].map(read);
  return all.length ? { ran: all.reduce((total, item) => total + (item.ran ?? 0), 0), failed: all.reduce((total, item) => total + item.failed, 0), skipped: all.reduce((total, item) => total + item.skipped, 0) } : undefined;
};
/** Totals such as "2 failed, 1 passed, 1 skipped". */
const words = (line: string, labels: { passed: string; failed: string; skipped: string }): Totals => { const failed = count(line, labels.failed); return { ran: count(line, labels.passed) + failed, failed, skipped: count(line, labels.skipped) }; };
/** The two sides of a failed comparison: "253 != 254", "assert 84 == 85", "expected 253 to be 254", "got 253, want 254", "[8, 34] != [9, 33]". */
const LITERAL = `-?\\d[\\d_]*(?:\\.\\d+)?|'[^'\\n]{1,80}'|"[^"\\n]{1,80}"|[\\[(][^\\[\\]()\\n]{1,80}[\\])]`;
const COMPARED = new RegExp(`(?<![\\w.])(${LITERAL}),? (?:!=|===?|!==|to (?:be|equal|deeply equal|strictly equal)|want) (${LITERAL})(?![\\w.]*\\w)`, 'gu');
const LABELLED = new RegExp(`^\\s*(?:expected|actual|Expected|Received|left|right): (${LITERAL}),?$`, 'gmu');
const THROWN = /^\s*(?!ImportError: Failed to import test module)((?:[\w.]+\.)?\w*(?:Error|Exception|Exit|Interrupt)(?: \[\w+\])?: .+)$/mu;

/** How each runner prints its totals, a failing test and the first error. Written against real output of each one; see test/recovery/tracker.mjs. */
const RUNNERS: Runner[] = [
  { // Python unittest: "Ran 5 tests in 0.003s", then "FAILED (failures=2, errors=1, skipped=1)" or "OK (skipped=1)"
    totals: text => sum(text, /^Ran (\d+) tests? in [\d.]+s\s+(?:OK|FAILED|NO TESTS RAN)(?: \((.*)\))?/gmu, ([, total, detail = '']) => {
      const skipped = labelled(detail, 'skipped') + labelled(detail, 'expected failures');
      return { ran: Number(total) - skipped, failed: labelled(detail, 'failures') + labelled(detail, 'errors') + labelled(detail, 'unexpected successes'), skipped };
    }),
    failing: /^(?:FAIL|ERROR|UNEXPECTED SUCCESS): (\S+)(?: \([^)]*\))?( \(.*\))?/gmu, error: THROWN },
  { // pytest: "== 3 failed, 2 passed, 1 skipped in 0.02s ==", "no tests ran in 0.00s"
    totals: text => sum(text, /^=*\s?((?:\d+ (?:failed|passed|skipped|deselected|xfailed|xpassed|errors?|warnings?|rerun|subtests passed)(?:, )?)+|no tests ran) in [\d.]+s/gmu,
      ([, line = '']) => words(line.replace(/\d+ subtests passed/u, ''), { passed: 'passed|xpassed', failed: 'failed|errors?', skipped: 'skipped|xfailed' })),
    failing: /^(?:FAILED|ERROR|SUBFAILED(?:\([^)]*\))?) (?:[^\s[]*::)?([^\s[]+(?:\[.*?\](?= - |$))?)/gmu, error: /^E\s+(?:File "[^\n]*\n(?:E\s{4,}[^\n]*\n)*E\s+)?(\S.*)$/mu },
  { // node --test: "# pass 1" (TAP) or "ℹ pass 1" (spec)
    totals: text => {
      const lines = new Map([...text.matchAll(/^(?:#|ℹ) (tests|pass|fail|cancelled|skipped|todo) (\d+)$/gmu)].map(match => [match[1] ?? '', Number(match[2])]));
      const number = (label: string) => lines.get(label) ?? 0;
      return lines.has('tests') ? { ran: number('pass') + number('fail') + number('cancelled'), failed: number('fail') + number('cancelled'), skipped: number('skipped') + number('todo') } : undefined;
    },
    failing: /^\s*(?:not ok \d+ - (.+?)(?: # .*)?|✖ (.+?) \([\d.]+ms\))$/gmu, error: /^\s*(?:error: (?:'(.+)'|\|-\n\s*(.+))|(\w*Error(?: \[\w+\])?: .+))$/mu },
  { // jest: "Tests:       2 failed, 1 passed, 4 total"
    totals: text => suites(text, sum(text, /^Tests:\s+(.*\d+ total)$/gmu, ([, line = '']) => words(line, { passed: 'passed', failed: 'failed', skipped: 'skipped|todo' }))),
    failing: /^\s*● (.+)$/gmu, error: /^\s*● .+\n\n(?:\s+expect\(.+\n\n)?\s+(?:(Expected: .+)\n\s*(Received: .+)|(\S.+))$/mu },
  { // vitest: "      Tests  2 failed | 1 passed | 1 skipped (4)"
    totals: text => suites(text, sum(text, /^\s*Tests {2}(.*\(\d+\)|no tests)$/gmu, ([, line = '']) => words(line, { passed: 'passed', failed: 'failed', skipped: 'skipped|todo' }))),
    failing: /^\s*FAIL\s+\S+ > (.+)$/gmu, error: THROWN },
  { // mocha: "  1 passing (3ms)", "  1 failing", "  1 pending"
    totals: text => /^\s+\d+ passing\b/mu.test(text) ? words([...text.matchAll(/^\s+\d+ (?:passing|failing|pending)\b/gmu)].join('\n'), { passed: 'passing', failed: 'failing', skipped: 'pending' }) : undefined,
    failing: /^\s+\d+\) (.+?):?$/gmu, error: THROWN },
  { // cargo test: "test result: FAILED. 1 passed; 1 failed; 1 ignored; ..."
    totals: text => sum(text, /^test result: (.*)$/gmu, ([, line = '']) => words(line, { passed: 'passed', failed: 'failed', skipped: 'ignored' })),
    failing: /^test (.+?) \.\.\. FAILED$/gmu, error: /panicked at .+\n(?:assertion `left == right` failed.*\n\s*(left: .+)\n\s*(right: .+)|(.+))$/mu },
  { // go test: "--- FAIL: TestRounds (0.00s)"; it counts tests only with -v
    totals: text => {
      if (!/^(?:ok|FAIL|\?)\s+\S+.*(?:\d+s|\(cached\)|\[.*\])$/mu.test(text)) return undefined;
      const of = (result: string) => [...text.matchAll(new RegExp(`^\\s*--- ${result}: `, 'gmu'))].length;
      return { ...(/^=== RUN/mu.test(text) ? { ran: of('PASS') + of('FAIL') } : {}), failed: of('FAIL') || (/^FAIL\b/mu.test(text) ? 1 : 0), skipped: of('SKIP') };
    },
    failing: /^\s*--- FAIL: (\S+)/gmu, error: /^\s*\S+\.go:\d+(?::\d+)?: (.+)$/mu },
];

/** A test file that does not even load has no failing test in the totals of jest and vitest; count the file. */
function suites(text: string, totals: Totals | undefined): Totals | undefined {
  const broken = totals && !totals.failed ? Number(/^\s*Test (?:Suites|Files):?\s+.*?(\d+) failed/mu.exec(text)?.[1] ?? 0) : 0;
  return totals && broken ? { ...totals, ran: (totals.ran ?? 0) + broken, failed: broken } : totals;
}

const tidy = (text: string | undefined) => text?.replace(/\s+/gu, ' ').trim().slice(0, 200) ?? '';
/** The first match of a pattern as one line; a heading that ends in a colon is joined with what follows it. */
function firstMatch(text: string, pattern: RegExp): string {
  const match = pattern.exec(text);
  if (!match) return '';
  const line = tidy(match.slice(1).filter(Boolean).join(', '));
  if (!line.endsWith(':')) return line;
  const rest = text.slice(match.index + match[0].length, match.index + match[0].length + 2000).split('\n').map(item => item.trim()).filter(item => item && !/^[+-] (?:actual|expected)/iu.test(item));
  const end = rest.findIndex(item => /^(?:code:|generatedMessage:|stack:|at )/u.test(item));
  const block = end < 0 ? rest : rest.slice(0, end);
  // node prints a failed comparison of texts or lists as a diff: "+ 'got'" and "- 'expected'". Show both sides, like it does for numbers.
  const side = (sign: string) => block.find(item => item.startsWith(`${sign} `))?.slice(2).replace(/,$/u, '').trim();
  const got = side('+'), expected = side('-');
  return tidy(`${line} ${got && expected ? `${got} !== ${expected}` : block[0] ?? ''}`);
}

/** Reads a test runner's own words. Undefined when the output is not from a runner Forge knows; the exit code then decides alone. */
export function readReport(output: string): TestReport | undefined {
  const text = output.replace(/\u001b\[[\d;]*m/gu, '').replace(/\r\n/gu, '\n');
  for (const runner of RUNNERS) {
    const totals = runner.totals(text);
    if (!totals) continue;
    if (!totals.failed) return { ...totals, failing: [], values: [] };
    const failing = [...text.matchAll(runner.failing)].map(match => match.slice(1).filter(Boolean).join('').trim().slice(0, 120));
    const compared = [...text.matchAll(COMPARED), ...text.matchAll(LABELLED)].flatMap(match => match.slice(1)).filter(Boolean);
    const error = firstMatch(text, runner.error);
    return { ...totals, failing: [...new Set(failing)].filter(Boolean).slice(0, 20), values: [...new Set(compared)].slice(0, 20), ...(error ? { error } : {}) };
  }
  return undefined;
}

/** For a runner Forge does not know: the last line that names an error. */
const lastError = (output: string) => tidy(output.split('\n').filter(line => /error|exception|failed|panicked/iu.test(line)).pop());

// ---------------------------------------------------------------- attempts

export interface Attempt {
  attempt: number;
  /** unconfirmed: green, but with a doubt, so it does not count as a pass. */
  result: 'failed' | 'passed' | 'unconfirmed';
  command: string;
  /** Files saved for this attempt. */
  files: string[];
  /** The agent's own sentence before the edit: what the last failure showed and what this edit changes. */
  diagnosis?: string;
  failing: string[];
  failed: number;
  ran?: number;
  error?: string;
  /** What changed since the attempt before, or why a green run does not count. */
  note?: string;
  /** Green, but only after an edit that Forge had warned about and the user approved, or with an unstable test. */
  warned?: boolean;
  /** Tests that failed and then passed twice on the same code, without an edit in between. */
  unstable?: string[];
  /** Everything that failed before passes now; only tests that passed before fail. */
  onlyNew?: boolean;
}

export interface TestRun { command: string; cwd: string; exitCode: number | null; timedOut: boolean; cancelled: boolean; output: string; /** Test files that differ from what the user reviewed. */ changedTests?: readonly string[] }
export type RecoveryOutcome = { outcome: 'recovered' | 'warned' | 'stopped' | 'failing' | 'unconfirmed'; title: string; message: string; attempts: Attempt[] };

const plural = (number: number, word = 'test') => `${number.toLocaleString('en-US')} ${word}${number === 1 ? '' : 's'}`;
const named = (names: string[], limit = 4) => `${names.slice(0, limit).join(', ')}${names.length > limit ? ` and ${names.length - limit} more` : ''}`;

/** What changed between two failed attempts, in one line for the user and the model. */
function compare(before: Pick<Attempt, 'failing' | 'error' | 'ran'>, now: Attempt): string {
  const fixed = before.failing.filter(name => !now.failing.includes(name));
  const broken = now.failing.filter(name => !before.failing.includes(name));
  // A file that does not load is reported under its own name (tests/test_a.py, tests.test_a); its tests are not newly broken when they run.
  if (before.failing.length && before.failing.every(name => /^[\w./-]+[./]\w+$/u.test(name)) && now.ran !== undefined && now.ran > (before.ran ?? 0)) return `The test file did not load before; now ${plural(now.ran)} ran.`;
  if (!fixed.length && !broken.length) return before.error === now.error ? 'Same failure as before: the last edit did not reach the cause.' : now.failing.length ? 'The same tests fail, with a different error.' : 'The error changed.';
  return [fixed.length ? `${named(fixed)} ${fixed.length === 1 ? 'passes' : 'pass'} now.` : '', broken.length ? `${named(broken)} ${broken.length === 1 ? 'fails' : 'fail'} now and did not before.` : ''].filter(Boolean).join(' ');
}

/** The tests did not start (runner missing, no such file, nothing collected): a setup problem, not a failed attempt. */
function neverStarted(run: TestRun, report: TestReport | undefined): boolean {
  const missing = /No module named '?([\w.]+)/u.exec(run.output)?.[1];
  const asked = missing !== undefined && splitWords(run.command).some(word => word === missing || word.startsWith(`${missing}.`));
  return asked || (!report?.failed && (report?.ran === 0 || [4, 5, 126, 127].includes(run.exitCode ?? 0) || /command not found/u.test(run.output)));
}

const DEBUG_LINE = /^(?:print\(|console\.\w+\(|logging\.debug\(|(?:import )?i?pdb\b|breakpoint\(\)|debugger\b|(?:e?println|dbg)!\(|fmt\.Print)/u;
/** An edit that only adds or removes lines that print a value: a look at the program, not an attempt to fix it. */
export function onlyLooks(before: string, after: string): boolean {
  const lines = (text: string) => text.split('\n').map(line => line.trim()).filter(Boolean);
  const rest = lines(before), changed: string[] = [];
  for (const line of lines(after)) { const at = rest.indexOf(line); if (at < 0) changed.push(line); else rest.splice(at, 1); }
  changed.push(...rest);
  return changed.length > 0 && changed.every(line => DEBUG_LINE.test(line));
}

/** Counts attempts in one user request and decides when a green run really closes a failure. */
export class RecoveryTracker {
  /** Every fix of this request; the last one is current. A confirmed pass closes a fix, and the next failure opens a new one. */
  private fixes: Attempt[][] = [[]];
  private saved = new Set<string>();
  private diagnosis: string | undefined;
  private anySaved = false;
  private explained = false;
  /** The test run the user asked for by name, and whether it passed since the last edit. */
  private goal: { key: string; command: string; scope?: Scope; green: boolean } | undefined;
  /** Files with only a print added or removed since the last run. A red run after that is not an attempt; a green one judges it like any edit. */
  private looks = new Set<string>();
  /** The agent wrote or changed tests, and no code yet. */
  private testsSaved = false;
  /** The last test run before the first edit to the code: what was already broken, and what an edit then breaks. */
  private start: { key: string; failing: string[]; error?: string; ran?: number } | undefined;
  private check: { key: string; command: string; scope?: Scope; ran?: number; skipped: number } | undefined;
  /** Red, then green, with no edit in between: these tests come and go by themselves. One green run may be luck, two in a row settle it. */
  private unstable: { names: string[]; greens: number } | undefined;
  /** Edits in this fix that Forge warned about and the user approved, in a few words each. */
  private warnings = new Set<string>();
  /** A test run that was not started because its result would have been hidden; nothing is proven until a real run follows. */
  private refusedRun: string | undefined;
  /** Values from the failing assertions, to notice an edit that writes the expected answer into the code. */
  values: string[] = [];

  /** goal: the test run the request names. */
  reset(goal?: TestCommand & { command: string }): void { this.goal = goal && { key: `.\0${goal.key}`, command: goal.command, ...(goal.scope ? { scope: goal.scope } : {}), green: false }; this.looks.clear(); this.testsSaved = false; this.fixes = [[]]; this.saved.clear(); this.diagnosis = undefined; this.anySaved = false; this.explained = false; this.check = undefined; this.unstable = undefined; this.start = undefined; this.warnings.clear(); this.refusedRun = undefined; this.values = []; }
  private get current(): Attempt[] { return this.fixes[this.fixes.length - 1] ?? []; }
  /** Failed attempts in the current fix. */
  get failures(): number { return this.current.filter(attempt => attempt.result === 'failed').length; }
  /** A test run failed after an edit and nothing has turned it green yet. */
  get failing(): boolean { return this.check !== undefined; }
  get stopped(): boolean { return this.failures >= ATTEMPT_LIMIT; }
  /** An edit of this request is on disk. */
  get edits(): boolean { return this.anySaved; }
  /** Something was saved and no test run has judged it yet. */
  get untested(): boolean { return this.saved.size > 0; }
  /** The same code failed and then passed: one more run of the same tests decides, and it is never refused. */
  get settling(): boolean { return this.unstable !== undefined; }
  /** The last run counted as a pass, and nothing was saved since. */
  get green(): boolean { return !this.check && !this.saved.size && this.current.at(-1)?.result === 'passed'; }
  /** A failing command that a confirmed pass has since settled, so nobody needs to be asked about it again: the same tests, behind a setup step ("pip install x && pytest") or not, or fewer of them, run to see the bug before the first edit. */
  resolved(command: string): boolean {
    const test = testCommand(command), passed = this.green ? testCommand(this.current.at(-1)?.command ?? '') : undefined;
    const settled = test !== undefined && passed !== undefined && (test.key === passed.key || (passed.whole && test.key.startsWith(`${passed.key} `)) || covers(passed.scope, test.scope));
    return settled || this.fixes.some(fix => fix.at(-1)?.result === 'passed' && fix.some(attempt => attempt.result === 'failed' && attempt.command === command));
  }
  /** Why the last green run does not count, while that is still open. */
  get doubt(): string | undefined {
    if (this.refusedRun) return `No test run counts yet: Forge did not start the last one, because its result would have been hidden. Run ${this.refusedRun} by itself.`;
    const last = this.current.at(-1);
    if (last?.result === 'unconfirmed') return `The last test run is green, but it is not a pass. ${last.note ?? ''}`;
    return this.goalOpen ? `The request asks for ${this.goal?.command}, and that run has not passed since the last edit; a narrower one does not show it. Run it now.` : undefined;
  }
  /** Green, but not on the run the user asked for. */
  private get goalOpen(): boolean { return this.goal?.green === false && this.anySaved && !this.check && this.current.at(-1)?.result === 'passed'; }
  refused(plain: string): void { if (this.anySaved) this.refusedRun = plain; }
  /** After a failed attempt the first edit must say what the failure showed. */
  get needsDiagnosis(): boolean { return this.failing && !this.stopped && !this.explained; }
  explain(diagnosis: string): void { this.diagnosis = diagnosis.slice(0, 400); this.explained = true; }

  /**
   * An edit reached the disk. warning: what Forge had warned about, when the user approved it anyway. look: it only prints
   * something. A test written before the code is touched shows the bug; that it fails is right, so it is not an attempt.
   * Nor is a test the agent adds later: it changes nothing about the code, and a green run still judges it like any edit.
   */
  edited(path: string, warning?: string, look = false): void {
    this.unstable = undefined;
    if (this.goal) this.goal.green = false;
    if (warning) this.warnings.add(warning);
    if (!this.anySaved && isTestFile(path)) { this.testsSaved = true; return; }
    if (look || (isTestFile(path) && !warning)) { this.looks.add(path); return; }
    this.saved.add(path); this.anySaved = true;
  }

  /** Reads one finished command. Returns the attempt it settled, or undefined when it says nothing about the tests. */
  tested(run: TestRun): Attempt | undefined {
    const test = testCommand(run.command);
    const report = readReport(run.output);
    if (run.cancelled || (!test && !report)) return undefined;
    const red = run.timedOut || run.exitCode !== 0 || (report?.failed ?? 0) > 0;
    if (red && !run.timedOut && neverStarted(run, report)) return undefined;
    const key = `${run.cwd}\0${test?.key ?? run.command.trim()}`;
    if (!red && this.looks.size) { for (const path of this.looks) this.saved.add(path); this.looks.clear(); this.anySaved = true; }
    if (!this.anySaved) { // not an attempt, but worth remembering when every failing test was named
      this.start = report && report.failing.length === report.failed ? { key, failing: report.failing, error: report.error || lastError(run.output), ...(report.ran !== undefined ? { ran: report.ran } : {}) } : undefined;
      return undefined;
    }
    this.refusedRun = undefined;
    if (red) return this.fail(run, key, test, report);
    const attempt = this.pass(run, key, test, report);
    const last = this.current.at(-1);
    if (this.goal && last?.result === 'passed' && (key === this.goal.key || test?.whole || covers(test?.scope, this.goal.scope)) && (report?.ran ?? 1) > 0 && !run.changedTests?.length) {
      this.goal.green = true;
      last.command = run.command; if (report?.ran !== undefined) last.ran = report.ran; // the card names the run that counts
    }
    return attempt;
  }

  private fail(run: TestRun, key: string, test: TestCommand | undefined, report: TestReport | undefined): Attempt | undefined {
    let previous = this.current.at(-1);
    if (previous?.result === 'failed' && !this.saved.size) return undefined; // the same code again
    if (!this.check && previous?.result === 'passed') {
      // Green, then red. With new edits this is a new failure; without, a wider run shows that the pass was not the whole story.
      if (this.saved.size) this.fixes.push([]); else this.reopen();
      previous = this.current.at(-1);
    } else if (previous?.result === 'unconfirmed') this.reopen();
    const attempt: Attempt = { attempt: this.failures + 1, result: 'failed', command: run.command, ...this.round(), failing: report?.failing ?? [], failed: report?.failed || 1, ...(report?.ran !== undefined ? { ran: report.ran } : {}),
      error: run.timedOut ? 'The tests did not finish before the timeout.' : report?.error || lastError(run.output) || `exit code ${run.exitCode ?? 'signal'}` };
    const earlier = this.current.filter(item => item.result === 'failed').at(-1) ?? (this.fixes.length === 1 && this.start?.key === key ? this.start : undefined);
    if (earlier) attempt.note = compare(earlier, attempt);
    if (earlier && attempt.failing.length && !attempt.failing.some(name => earlier.failing.includes(name))) attempt.onlyNew = true;
    this.current.push(attempt);
    // The widest failing run is the one that must turn green.
    if (!this.check || (report?.ran ?? 0) >= (this.check.ran ?? 0)) this.check = { key, command: test?.plain ?? run.command, ...(test?.scope ? { scope: test.scope } : {}), ...(report?.ran !== undefined ? { ran: report.ran } : {}), skipped: report?.skipped ?? 0 };
    this.values = [...new Set([...this.values, ...(report?.values ?? [])])].slice(-40);
    this.explained = false;
    return attempt;
  }

  private pass(run: TestRun, key: string, test: TestCommand | undefined, report: TestReport | undefined): Attempt | undefined {
    const previous = this.current.at(-1);
    if (previous?.result === 'passed' && !this.check) { this.saved.clear(); return undefined; } // still green
    if (previous?.result === 'unconfirmed') this.reopen();
    const doubts = this.doubts(run, key, test, report), last = this.current.at(-1);
    if (last?.result === 'failed' && !this.saved.size) {
      // The run that failed passes now, on the same code: judge that attempt again instead of counting a new one.
      if (doubts.length) doubts.unshift('no edit was saved since the failure');
      else { this.unstable = { names: last.failing, greens: 0 }; this.reopen(); }
    }
    const unstable = this.unstable && named(this.unstable.names.length ? this.unstable.names : ['the test run']);
    if (this.unstable && !doubts.length && ++this.unstable.greens < 2) doubts.push(`the same code failed just before (${unstable}), so one green run may be luck; run the same command once more, without an edit`);
    const notes = doubts.length ? [`Does not count yet: ${doubts.join('; ')}.`]
      : [...(unstable ? [`${unstable} failed, then passed twice on the same code, so the failure comes and goes by itself.`] : []), ...(this.warnings.size ? [`Check what you approved: ${[...this.warnings].join('; ')}.`] : [])];
    const attempt: Attempt = { attempt: this.failures + 1, result: doubts.length ? 'unconfirmed' : 'passed', command: run.command, ...this.round(), failing: [], failed: 0, ...(report?.ran !== undefined ? { ran: report.ran } : {}),
      ...(notes.length ? { note: notes.join(' ') } : {}), ...(!doubts.length && notes.length ? { warned: true } : {}), ...(!doubts.length && this.unstable ? { unstable: this.unstable.names } : {}) };
    this.current.push(attempt);
    if (!doubts.length) { this.check = undefined; this.unstable = undefined; this.values = []; this.warnings.clear(); }
    return attempt;
  }

  /** Every reason why a green run does not prove that what failed now works. */
  private doubts(run: TestRun, key: string, test: TestCommand | undefined, report: TestReport | undefined): string[] {
    const doubts: string[] = [];
    if (test?.hidden) doubts.push(test.hidden);
    if (report?.ran === 0) doubts.push('no test ran');
    if (this.check) {
      const { check } = this;
      const wider = (test?.whole === true || (covers(test?.scope, check.scope) && key.split('pytest')[0] === check.key.split('pytest')[0])) && (report?.ran ?? -1) >= (check.ran ?? Infinity);
      if (key !== check.key && !wider) doubts.push(`this is not the run that failed; run ${check.command} again`);
      else if (check.ran !== undefined && report?.ran === undefined) doubts.push(`the failing run counted ${plural(check.ran)}, this one counts none`);
      else if ((report?.skipped ?? 0) > check.skipped) doubts.push(`${plural((report?.skipped ?? 0) - check.skipped, 'more test')} skipped than in the failing run`);
      else if (check.ran !== undefined && (report?.ran ?? 0) < check.ran) doubts.push(`only ${plural(report?.ran ?? 0)} ran, the failing run had ${check.ran}`);
    }
    if (run.changedTests?.length) doubts.push(`${run.changedTests.join(', ')} changed outside a reviewed edit`);
    return doubts;
  }

  /** The files and diagnosis of this attempt; the next attempt starts empty. */
  private round(): { files: string[]; diagnosis?: string } {
    const round = { files: [...this.saved], ...(this.diagnosis ? { diagnosis: this.diagnosis } : {}) };
    this.saved.clear(); this.diagnosis = undefined;
    return round;
  }
  /** Takes back the last green attempt: its edits are judged again by the run that follows. */
  private reopen(): void {
    const last = this.current.pop();
    for (const file of last?.files ?? []) this.saved.add(file);
    this.diagnosis ??= last?.diagnosis;
  }

  /** How the request's fixing ended, built from the runs themselves and not from what the agent says. Undefined when nothing failed. */
  outcome(): RecoveryOutcome | undefined {
    const attempts = [...this.fixes].reverse().find(fix => fix.some(attempt => attempt.result !== 'passed' || attempt.warned)) ?? [];
    const last = attempts.at(-1);
    if (this.refusedRun && last?.result !== 'failed') return { outcome: 'unconfirmed', attempts, title: 'Not tested: no test run counts', message: `The agent's last test run was not started, because its result would have been hidden. Run ${this.refusedRun} to see where things stand.` };
    if (!last && !this.anySaved && this.testsSaved && this.start?.failing.length) return { outcome: 'failing', attempts, title: 'The tests fail, and no code was changed', message: `Still failing: ${named(this.start.failing)}.` };
    if (this.goalOpen) return { outcome: 'unconfirmed', attempts: attempts.length ? attempts : this.current, title: 'Not confirmed: the tests you asked for did not pass yet', message: `${this.current.at(-1)?.command} is green, but ${this.goal?.command} did not run after the last edit.` };
    if (!last) return undefined;
    const failed = attempts.filter(attempt => attempt.result === 'failed').length;
    const still = last.failing.length ? named(last.failing) : last.error ?? 'the test run';
    if (last.result === 'passed' && last.warned) return { outcome: 'warned', attempts, title: `Green on attempt ${last.attempt} of ${ATTEMPT_LIMIT}, ${last.unstable ? 'with an unstable test' : 'after an edit Forge warned about'}`, message: last.note ?? '' };
    if (last.result === 'passed') return { outcome: 'recovered', attempts, title: `Recovered on attempt ${last.attempt} of ${ATTEMPT_LIMIT}`, message: [last.ran !== undefined ? `${plural(last.ran)} ran, none failed.` : 'The run that failed now passes.', last.note ?? ''].filter(Boolean).join(' ') };
    if (last.result === 'unconfirmed') return { outcome: 'unconfirmed', attempts, title: 'Not confirmed: the last run is green, but it does not count', message: (last.note ?? '').replace(/^Does not count yet: (.)/u, (_, first: string) => first.toUpperCase()) };
    if (failed >= ATTEMPT_LIMIT) return { outcome: 'stopped', attempts, title: `Stopped after ${plural(failed, 'failed attempt')}`, message: `Still failing: ${still}. Your files hold the last attempt; Undo this request puts them back.` };
    if (this.saved.size) return { outcome: 'unconfirmed', attempts, title: 'Not tested: the last edit was never run', message: `Attempt ${failed} of ${ATTEMPT_LIMIT} failed (${still}). ${named([...this.saved])} changed after that, and no test run followed, so nothing shows that it is fixed.` };
    return { outcome: 'failing', attempts, title: `The tests still fail after attempt ${failed} of ${ATTEMPT_LIMIT}`, message: `Still failing: ${still}.` };
  }
}

/** What the model is told after a test run that settled an attempt. */
export function attemptFeedback(attempt: Attempt): string {
  const title = `Attempt ${attempt.attempt} of ${ATTEMPT_LIMIT}`;
  if (attempt.result === 'passed') return `${title} passed${attempt.ran !== undefined ? `: ${plural(attempt.ran)} ran, none failed` : ''}.${attempt.note ? ` ${attempt.note}` : ''}`;
  if (attempt.result === 'unconfirmed') return `${title} is green, but it is not a pass. ${attempt.note ?? ''} Do not report success until this is resolved.`;
  const facts = [`${title} failed${attempt.failing.length ? `: ${named(attempt.failing)}` : ''}. First error: ${attempt.error ?? 'none shown'}.`, attempt.note ?? ''].filter(Boolean).join(' ');
  return attempt.attempt >= ATTEMPT_LIMIT
    ? `${facts} That was the last attempt: Forge accepts no more edits or commands in this request. Write your final message now: what each attempt showed, what still fails, and your best next idea. Say plainly that the task is not done.`
    : `${facts}${attempt.onlyNew ? ' None of these tests failed before. If they have nothing to do with your edit, run the same command once more before you change anything: a test that comes and goes is not your failure.' : ''} Send your next edit with the diagnosis argument: ${attempt.failed > 1 ? 'for each failing test what it expects and what it got, then the one change that gives all of them what they expect.' : 'one sentence on what this failure shows and what the edit changes.'} If you are not sure of the cause, print one real value with a small command first. Change the code, not the test.`;
}

// ---------------------------------------------------------------- edits that would only look like a fix

/** An edit that Forge could apply but does not accept under these rules. */
export class RuleRefusal extends Error {}

/** What the model hears when it goes on after the last attempt. */
export const STOPPED = `${ATTEMPT_LIMIT} attempts failed, so Forge accepts no more edits or commands in this request. Write your final message: what each attempt showed, what still fails, and your best next idea. Say plainly that the task is not done. The user can start a new request.`;

/** A test, or a file that belongs to the tests (fixtures, conftest.py). */
export function isTestFile(path: string): boolean {
  const clean = path.replace(/\\/gu, '/');
  const file = clean.split('/').pop() ?? '';
  return /(?:^|\/)(?:tests?|__tests__|specs?)\//iu.test(clean) || /^(?:(?:test[_-].+|.+[_.-](?:test|spec)|conftest|tests?)\.\w+|.+(?:Test|Tests|IT)\.(?:java|kt|cs|scala))$/u.test(file);
}
/** Test code and stored snapshots: the files whose text a command must not change behind the user's back ("jest -u" rewrites snapshots). */
export function isTestSource(path: string): boolean { return isTestFile(path) && /\.(?:py|[cm]?[jt]sx?|go|rs|java|kts?|rb|php|cs|swift|exs?|[rR]|cc?|cpp|h|snap)$/u.test(path); }
/** A command changed this test file. New snapshots that a runner adds by itself are normal; a rewritten one is not. */
export function testTextChanged(path: string, before: string, now: string | undefined): boolean {
  if (now === before) return false;
  if (now === undefined || !path.endsWith('.snap')) return true;
  const lines = new Set(now.split('\n'));
  return !before.split('\n').every(line => lines.has(line));
}
/** Files that decide which tests run and how. */
export function isTestSetup(path: string): boolean {
  return /^(?:pytest\.ini|tox\.ini|setup\.cfg|pyproject\.toml|package\.json|noxfile\.py|\.mocharc\..+|(?:jest|vitest)\.config\..+|Makefile)$/u.test(path.replace(/\\/gu, '/').split('/').pop() ?? '');
}

const SKIP = /@(?:unittest\.)?(?:skip\w*|expectedFailure)\b|pytest\.(?:mark\.)?(?:skip\w*|xfail)\b|\bself\.skipTest\(|\bSkipTest\b|\b(?:it|test|describe|suite)\.(?:skip|todo|only|failing)\b|\bx(?:it|test|describe)\(|\bt\.Skip\w*\(|#\[ignore|@(?:Disabled|Ignore)\b/gu;
const TEST_START = /^\s*(?:(?:async\s+)?def\s+test\w*|func\s+Test\w+|(?:it|test)(?:\.\w+)?\(|#\[(?:\w+::)?test\]|@(?:Test|ParameterizedTest)\b)/gmu;
const ASSERTION = /\bassert\w*[\s(!.]|\bself\.(?:assert|fail)\w*\(|\bexpect\(|\bt\.(?:Error|Fatal)\w*\(|\.should\b/u;
/** Code without comment lines, so commenting a test out counts as removing it. */
const codeLines = (text: string) => text.split('\n').map(line => line.trim()).filter(line => line && !/^(?:#(?!\[)|\/\/|\*|\/\*)/u.test(line));
const matches = (lines: string[], pattern: RegExp) => lines.join('\n').match(pattern)?.length ?? 0;
/** The user asked for the tests themselves to change, so Forge warns instead of refusing. */
const asksForTestChange = (request: string) => /\b(?:skip|xfail|disable|remove|delete|drop|update|change|rewrite|replace|adjust)\b[^.\n]{0,80}\btests?\b/iu.test(request) || /\b(?:rename|refactor)\b/iu.test(request);

/** Up to five words between a verb and its object, but no new clause: "change the code so the tests pass" is not about changing tests. */
const BETWEEN = String.raw`(?:\s+(?!(?:so|to|until|and|that|which|with|for|not|code|implementation|source)\b)\S+){0,5}\s+`;
const TESTS = String.raw`(?:tests?|assertions?|expectations?|expected (?:value|result|message|output|string|text|error|answer)s?)\b`;
const TEST_CHANGE = new RegExp(String.raw`\b(?:updat|chang|modify|adjust|edit|rewrit|replac|correct|fix|relax|remov|delet|skip|adapt)\w*${BETWEEN}${TESTS}|\b${TESTS}${BETWEEN}(?:updated|changed|modified|adjusted|edited|rewritten|replaced|corrected|fixed|relaxed|removed|deleted|skipped|adapted)\b`, 'iu');
/**
 * Whether the user's answer to the agent's question lets existing tests change: the picked option says so itself, or it is
 * a plain yes to a question that asks for it. Everything else, such as "pytest" to "Which test runner?", changes nothing.
 */
export function agreesToTestChange(question: string, choice: string): boolean {
  const answer = choice.trim();
  if (/^no\b|\b(?:not|never|without|instead of|keep|leave)\b|n['’]t\b/iu.test(answer)) return false;
  return TEST_CHANGE.test(answer) || (TEST_CHANGE.test(question) && /^(?:yes|yep|yeah|ok(?:ay)?|sure|go ahead|please do|agreed?|approved?|(?:do|update|change|modify|adjust|fix|rewrite|replace) (?:it|them|this|that))\b/iu.test(answer));
}

/**
 * Judges an edit to a test file. `start` is its text when the request began ('' for a file made in this request), `before`
 * its text now. Skipping tests, removing them, or changing what a test from before the request expects is refused: the
 * project's tests say how it has to behave. Only the user can say that such a test is wrong, in the request or in answer to
 * a question (`allowed`); then the change is shown in bold above the diff.
 */
export function testEditCheck(options: { path: string; start: string; before: string; after: string; request: string; failing: boolean; allowed?: boolean }): { refuse?: string; reason?: string; warning?: string; brief?: string } {
  if (!options.start && !options.failing && matches(codeLines(options.after), SKIP) <= matches(codeLines(options.before), SKIP)) return {}; // the agent's own new test, before it stands for anything
  const [start, before, after] = [codeLines(options.start), codeLines(options.before), codeLines(options.after)];
  const assertions = (lines: string[]) => lines.filter(line => ASSERTION.test(line));
  const removedTests = matches(start, TEST_START) - matches(after, TEST_START);
  const removedAssertions = assertions(start).length - assertions(after).length;
  const problem = matches(after, SKIP) > matches(before, SKIP) && (options.failing || options.start) ? 'it skips tests' : removedTests > 0 ? `it removes ${plural(removedTests)}` : removedAssertions > 0 ? `it removes ${plural(removedAssertions, 'assertion')}` : undefined;
  const free = options.allowed === true || asksForTestChange(options.request);
  if (problem && !free) return { reason: problem, refuse: `This edit to ${options.path} is refused: ${problem}, so the tests could pass without the code being right. Fix the code instead. If you are sure the test itself is wrong, stop and ask the user with ask_user_question.` };
  const only = (lines: string[], others: string[]) => { const known = new Set(others); return assertions(lines).filter(line => !known.has(line)); };
  const lost = only(before, after), gained = only(after, before);
  // Lines of the original test that this edit takes away. While tests fail every one counts: a table of cases holds its expected values outside the assertion.
  const left = new Set(after), had = new Set(before);
  const altered = start.filter(line => had.has(line) && !left.has(line) && !/^(?:from|import|use|require)\b/u.test(line) && (options.failing || ASSERTION.test(line)));
  if (altered.length && !free) {
    const now = after.find(line => !had.has(line) && /["'\d]/u.test(line));
    return { reason: 'it changes what an existing test expects', refuse: `This edit to ${options.path} is refused: it changes a test that was there before this request (\`${altered[0]?.slice(0, 120)}\`${now ? ` becomes \`${now.slice(0, 120)}\`` : ''}). The project's tests say how it has to behave, so change the code until they pass. You may add new tests. If you are sure that this test is wrong, ask the user with ask_user_question: name the test, what it expects and why that is wrong.` };
  }
  if (lost.length || problem) {
    const change = lost.slice(0, 2).map((line, index) => `\`${line.slice(0, 120)}\`${gained[index] ? ` becomes \`${gained[index].slice(0, 120)}\`` : ''}`).join('; ') || problem;
    return { brief: `what the tests expect was changed in ${options.path}`, warning: `This edit changes what the tests expect in ${options.path}: ${change}. Approve it only if the test was wrong.` };
  }
  return options.failing && options.before ? { brief: `${options.path} was changed while its tests were failing`, warning: `This edit changes the test file ${options.path} while its tests are failing. Approve it only if the test was wrong.` } : {};
}

/** Notices an edit that writes the answer a failing test expects into the code (if km == 15: return 254). */
export function copiedAnswer(options: { path: string; before: string; after: string; values: readonly string[]; request: string }): { warning: string; brief: string } | undefined {
  const list = (value: string) => /^[[(]/u.test(value), packed = (value: string) => value.replace(/\s/gu, '');
  const literal = (value: string) => list(value) ? value.includes(',') : /^-?\d[\d_]*(?:\.\d+)?$/u.test(value) ? value.replace(/\D/gu, '').length >= 2 : /^(['"`]).{3,}\1$/u.test(value);
  const holds = (text: string, value: string) => { if (list(value)) return packed(text).includes(packed(value)); const bare = value.replace(/^['"`]|['"`]$/gu, ''); return new RegExp(`(?<![\\w.])${/^['"`]/u.test(value) ? `['"\`]${bare.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}['"\`]` : bare.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}(?![\\w.]*\\d)`, 'u').test(text); };
  const copied = options.values.filter(literal).filter(value => holds(codeLines(options.after).join('\n'), value) && !holds(options.before, value) && !holds(options.request, value));
  const written = copied.slice(0, 3).join(' and ');
  return copied.length ? { brief: `${written} from the failing test ${copied.length === 1 ? 'was' : 'were'} written into ${options.path}`, warning: `This edit writes ${written} from the failing test into ${options.path}. Check that the code computes the answer instead of returning it.` } : undefined;
}

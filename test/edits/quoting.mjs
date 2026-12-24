// Edits whose quotes a model escaped once too often. The spoilt texts are what gemini-3-1-flash-lite sent in recorded runs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { repairQuoting } from '../../out/edits/quoting.js';
import { missHint } from '../../out/edits/EditService.js';

const spoil = text => text.replaceAll('"', '\\"');
const HOURS = '"""Hours worked, for payroll."""\nfrom datetime import datetime\n\n# How the time clock writes a time, for example "2026-06-10 22:00".\nCLOCK_FORMAT = "%Y-%m-%d %H:%M"\n';

test('a new_text with a backslash before every quote is repaired, and so is one that only spoilt the docstring', () => {
  assert.deepEqual(repairQuoting({ path: 'payroll/hours.py', source: '', newText: spoil(HOURS) }), { newText: HOURS });
  assert.deepEqual(repairQuoting({ path: 'payroll/hours.py', source: '', newText: HOURS.replace('"""Hours worked, for payroll."""', '\\"\\"\\"Hours worked, for payroll.\\"\\"\\"') }), { newText: HOURS });
  const spanning = 'def f():\n    """Say "hi".\n\n    More "words".\n    """\n    return "x"\n';
  assert.equal(repairQuoting({ path: 'a.py', source: '', newText: spoil(spanning) }).newText, spanning, 'A docstring over several lines is closed again.');
  assert.equal(repairQuoting({ path: 'a.py', source: '', newText: '    raise ValueError(\\"say \\\\\\"hi\\\\\\"\\")' }).newText, '    raise ValueError("say \\"hi\\"")', 'A quote that has to stay escaped keeps one backslash.');
});

test('an edit escaped as a whole, line breaks too, becomes lines again', () => {
  const code = '    import math\n\n    fmt = f".{precision}g"\n    if x:\n        return "a\\nb"\n', folded = JSON.stringify(code).slice(1, -1);
  assert.equal(repairQuoting({ path: 'a.py', source: '', newText: folded }).newText, code);
  assert.deepEqual(repairQuoting({ path: 'a.py', source: `def f():\n${code}`, oldText: folded, newText: folded.replace('if x', 'if y') }), { oldText: code, newText: code.replace('if x', 'if y') });
  assert.equal(repairQuoting({ path: 'a.py', source: '', newText: '    text = "a\\nb\\nc"' }), undefined, 'A \\n inside quotes belongs there.');
});

test('an old_text is only changed when the file proves it', () => {
  const source = '            if hide_input:\n                echo(_("Error: The value you entered was invalid."), err=err)\n';
  const fixed = '                echo(_("Error: {e.message}").format(e=e), err=err)\n';
  assert.deepEqual(repairQuoting({ path: 'src/click/termui.py', source, oldText: spoil(source), newText: spoil(fixed) }), { oldText: source, newText: fixed });
  assert.equal(repairQuoting({ path: 'src/click/termui.py', source, oldText: source, newText: fixed }), undefined, 'Nothing to repair.');
  assert.equal(repairQuoting({ path: 'src/click/termui.py', source, oldText: 'echo(\\"something else\\")', newText: 'pass' }), undefined, 'Not in the file either way: the usual error tells the model.');
  assert.deepEqual(repairQuoting({ path: 'CHANGES.rst', source: 'Show "x".\n', oldText: 'Show \\"x\\".', newText: 'Show \\"y\\".' }), { oldText: 'Show "x".', newText: 'Show "y".' });
});

test('a backslash that belongs there stays', () => {
  for (const [path, newText, source = ''] of [
    ['a.py', 'x = "say \\"hi\\""'], ['a.py', "x = 'say \\\"hi\\\"'"], ['a.py', 'def f():\n    """Example:\n\n        x = \\"\\"\\"text\\"\\"\\"\n    """\n'],
    ['a.js', 'const t = `\n  <a href=\\"x\\">\n`;'], ['run.sh', 'echo \\"hi\\"'], ['README.md', 'Write \\"x\\"'], ['a.py', '    \\"\\"\\"kept\\"\\"\\"', 'x\n    \\"\\"\\"kept\\"\\"\\"\n'],
  ]) assert.equal(repairQuoting({ path, source, newText }), undefined, newText);
});

test('a long passage quoted inexactly: the error names the line numbers to use instead', () => {
  const source = ['"""Hours."""', '', 'def hours_worked(start, end, zone):', '    """How long."""', '    tz = ZoneInfo(zone)', '    # a note', '    # another note', '    begin = parse(start)', '    return None', '', 'def other():', '    return None', ''].join('\n');
  const old = ['def hours_worked(start, end, zone):', '    """How long."""', '    tz = ZoneInfo(zone)', '    # a note', '    # some other note', '    begin = parse(start)', '    return None'].join('\n');
  assert.match(missHint(source, old, 'pass'), /^Your old_text begins like line 3 and ends like line 9\. To replace them, send start_line 3 and end_line 9 instead of old_text\.\nThe closest lines in the file:\n3: def hours_worked/u);
  assert.match(missHint(source, 'def hours_worked(start, end):\n    """How long."""', 'pass') ?? '', /^The closest lines/u, 'For a short passage the closest lines are enough.');
});

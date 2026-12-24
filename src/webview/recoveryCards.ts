import type { ActivityEntry } from '../shared/messages.js';

type AttemptEntry = Extract<ActivityEntry, { kind: 'attempt' }>;
type OutcomeEntry = Extract<ActivityEntry, { kind: 'recovery' }>;
type Result = AttemptEntry['result'];

const MARK: Record<Result, string> = { failed: '✗', passed: '✓', unconfirmed: '?' };
const WORD: Record<Result, string> = { failed: 'failed', passed: 'passed', unconfirmed: 'is green, but does not count' };
const number = (count: number) => count.toLocaleString('en-US');
const tests = (count: number) => `${number(count)} test${count === 1 ? '' : 's'}`;

function line(className: string, ...content: (string | HTMLElement)[]): HTMLElement {
  const element = document.createElement('div');
  element.className = className;
  element.append(...content);
  return element;
}
/** One square per allowed attempt, coloured by its result, so the state is readable at a glance. */
function track(results: Result[], limit: number): HTMLElement {
  const box = document.createElement('span');
  box.className = 'attempt-track';
  box.setAttribute('aria-hidden', 'true');
  for (let index = 0; index < Math.max(limit, results.length); index++) {
    const square = document.createElement('span');
    square.className = `attempt-square attempt-${results[index] ?? 'open'}`;
    box.append(square);
  }
  return box;
}
function result(entry: { result: Result; failed: number; ran?: number; failing: string[] }): string {
  const share = entry.ran !== undefined && entry.ran > entry.failed ? `${number(entry.failed)} of ${number(entry.ran)} failed: ` : '';
  if (entry.result === 'failed') return entry.failing.length ? `${share}${entry.failing.slice(0, 4).join(', ')}${entry.failing.length > 4 ? ` and ${entry.failing.length - 4} more` : ''}` : `${tests(entry.failed)} failed`;
  return entry.ran !== undefined ? `${tests(entry.ran)} ran, none failed` : 'exit code 0';
}

/** A row in the conversation: which attempt, which tests, the first error and what changed since the last one. */
export function attemptCard(entry: AttemptEntry): HTMLElement {
  const card = line(`activity-row activity-attempt attempt-${entry.result}${entry.warned ? ' attempt-warned' : ''}`);
  // Earlier attempts of this fix all failed: a pass or a doubt ends the row of squares.
  const past = Array.from({ length: entry.attempt - 1 }, (): Result => 'failed');
  card.append(line('attempt-title', `${MARK[entry.result]} Attempt ${entry.attempt} of ${entry.limit} ${WORD[entry.result]}`, track([...past, entry.result], entry.limit)));
  card.append(line('attempt-tests', result(entry)));
  if (entry.error) card.append(line('attempt-error', entry.error));
  if (entry.note) card.append(line('attempt-note', entry.note));
  if (entry.files.length) card.append(line('attempt-files', `After the edit to ${entry.files.join(', ')}`));
  return card;
}

const OUTCOME_MARK: Record<OutcomeEntry['outcome'], string> = { recovered: '✓', warned: '⚠', stopped: '✗', failing: '✗', unconfirmed: '?' };

/** Closes the request: every attempt with the agent's diagnosis, taken from the test runs and not from the agent's summary. */
export function outcomeCard(entry: OutcomeEntry): HTMLElement {
  const card = line(`activity-row activity-recovery recovery-${entry.outcome}`);
  card.append(line('recovery-title', `${OUTCOME_MARK[entry.outcome]} ${entry.title}`, track(entry.attempts.map(attempt => attempt.result), entry.limit)), line('recovery-message', entry.message));
  const list = document.createElement('ol');
  list.className = 'recovery-steps';
  for (const attempt of entry.attempts) {
    const item = document.createElement('li');
    item.className = `attempt-${attempt.result}`;
    if (attempt.diagnosis) item.append(line('recovery-diagnosis', attempt.diagnosis));
    item.append(line('recovery-result', `${MARK[attempt.result]} ${result(attempt)}${attempt.error ? ` · ${attempt.error}` : ''}`));
    list.append(item);
  }
  card.append(list, line('attempt-files', 'From the test runs themselves, not from the agent\'s summary.'));
  return card;
}

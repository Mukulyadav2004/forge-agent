// The two kinds of tasks. tasks/ holds small ones, with their own workspace. projects/ holds bugs of real open-source
// projects: the code from just before its maintainers fixed the bug, plus the tests they wrote for the fix. Both are
// fetched from the project's own repository by commit, so no code of theirs is kept here and nothing is made to fail.
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { suggestTestCommands } from '../../../out/context/projectContext.js';
import { prepareWorkspace, repository } from './forge.mjs';

const folders = ['tasks', 'projects'].map(kind => fileURLToPath(new URL(`../${kind}`, import.meta.url)));
export const namesOf = kind => readdirSync(folders[kind === 'projects' ? 1 : 0]).sort();
export function loadTask(name) {
  const folder = folders.map(parent => join(parent, name)).find(candidate => existsSync(join(candidate, 'task.json')));
  if (!folder) throw new Error(`There is no task "${name}". Choose one of: ${[...namesOf('tasks'), ...namesOf('projects')].join(', ')}.`);
  return { ...JSON.parse(readFileSync(join(folder, 'task.json'), 'utf8')), name, folder };
}
/** A fresh copy of a task as its own git repository, so the final diff shows only the agent's work. */
export const prepareTask = (task, target) => task.project ? prepareProject(task, target) : prepareWorkspace(join(task.folder, 'workspace'), target);

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 100_000_000, ...options });
  if (result.error || result.status !== 0) throw new Error(`${[command, ...args].join(' ').slice(0, 300)} failed: ${result.error?.message ?? `${result.stderr}${result.stdout}`.trim().slice(-1500)}`);
  return result.stdout;
}
/** git on the project's commits: each fix and the commit before it, fetched once, without the rest of the history. */
function history(task) {
  const store = join(repository, 'out-test', 'projects', `${task.name}.git`), git = (...args) => run('git', ['--git-dir', store, ...args]);
  if (!existsSync(store)) run('git', ['init', '-q', '--bare', store]);
  const missing = task.fixedBy.filter(commit => spawnSync('git', ['--git-dir', store, 'cat-file', '-e', `${commit}^:`]).status !== 0);
  if (missing.length) git('fetch', '-q', '--depth', '2', task.project, ...missing);
  return git;
}
/** Applies what the maintainers changed in some of their folders. */
export function applyFix(task, workspace, paths) {
  for (const commit of task.fixedBy) run('git', ['apply'], { cwd: workspace, input: history(task)('diff', `${commit}^`, commit, '--', ...paths) });
}
function prepareProject(task, target = realpathSync(mkdtempSync(join(tmpdir(), 'forge-eval-project-')))) {
  mkdirSync(target, { recursive: true });
  const git = (...args) => run('git', args, { cwd: target });
  git('init', '-q');
  appendFileSync(join(target, '.git', 'info', 'exclude'), '.venv/\n__pycache__/\n.pytest_cache/\n.benchmarks/\n*.egg-info/\n');
  const archive = join(target, '.git', 'before.tar');
  history(task)('archive', '--output', archive, `${task.fixedBy[0]}^`);
  run('tar', ['-xf', archive, '-C', target]);
  applyFix(task, target, task.tests);
  git('add', '-A'); git('-c', 'user.name=Forge demo', '-c', 'user.email=demo@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Start');
  // The environment Forge itself suggests for this project, with the versions its lock file pins.
  const paths = git('ls-files').trim().split('\n'), texts = new Map(paths.filter(path => /^[^/]+\.(?:toml|cfg|ini|txt|lock)$/u.test(path)).map(path => [path, readFileSync(join(target, path), 'utf8')]));
  const setup = suggestTestCommands({ paths, texts, environments: [], platform: process.platform }).slice(0, -1);
  for (const command of setup) run('sh', ['-c', command], { cwd: target, env: { ...process.env, PIP_QUIET: '1', PIP_DISABLE_PIP_VERSION_CHECK: '1' } });
  return target;
}

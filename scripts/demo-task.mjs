// Opens an eval task in VS Code with the extension loaded: a fresh copy in its own git repository, so the diff is only the agent's.
//   pnpm run demo:fares
//   pnpm run demo:task night-shift
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { prepareWorkspace, repository } from '../evals/recovery/lib/forge.mjs';

const tasks = join(repository, 'evals', 'recovery', 'tasks'), name = process.argv[2] ?? 'fares';
if (!existsSync(join(tasks, name, 'task.json'))) throw new Error(`There is no task "${name}". Choose one of: ${readdirSync(tasks).sort().join(', ')}.`);
const task = JSON.parse(readFileSync(join(tasks, name, 'task.json'), 'utf8'));
const target = join(repository, 'out-test', `demo-${name}`);
rmSync(target, { recursive: true, force: true });
prepareWorkspace(join(tasks, name, 'workspace'), target);
const opened = spawnSync('code', ['--new-window', `--extensionDevelopmentPath=${repository}`, target, '--goto', join(target, ...task.file.split('/'))], { stdio: 'inherit' });
if (opened.error) throw new Error('The code command was not found. In VS Code: Cmd+Shift+P, "Shell Command: Install code command in PATH".', { cause: opened.error });
console.log(`Fresh copy: ${target}\n\nPaste this into the Forge sidebar:\n\n${task.request}\n\nThe test command is: ${task.check}`);

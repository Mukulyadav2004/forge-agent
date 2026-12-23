// Opens the demo task in VS Code with the extension loaded: a fresh copy in its own git repository, so the diff is only the agent's.
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { prepareWorkspace, repository } from '../evals/recovery/lib/forge.mjs';

const source = join(repository, 'evals', 'recovery', 'tasks', 'fares');
const task = JSON.parse(readFileSync(join(source, 'task.json'), 'utf8'));
const target = join(repository, 'out-test', 'demo-fares');
rmSync(target, { recursive: true, force: true });
prepareWorkspace(join(source, 'workspace'), target);
const opened = spawnSync('code', ['--new-window', `--extensionDevelopmentPath=${repository}`, target, '--goto', join(target, 'fares', 'rates.py')], { stdio: 'inherit' });
if (opened.error) throw new Error('The code command was not found. In VS Code: Cmd+Shift+P, "Shell Command: Install code command in PATH".', { cause: opened.error });
console.log(`Fresh copy: ${target}\n\nPaste this into the Forge sidebar:\n\n${task.request}\n\nThe test command is: ${task.check}`);

// Opens an eval task in VS Code with the extension loaded: a fresh copy in its own git repository, so the diff is only the agent's.
//   pnpm run demo:click               a bug of a real project, fetched from its own repository
//   pnpm run demo:task humanize       any other name from evals/recovery/projects or evals/recovery/tasks
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { repository } from '../evals/recovery/lib/forge.mjs';
import { loadTask, prepareTask } from '../evals/recovery/lib/tasks.mjs';

const task = loadTask(process.argv[2] ?? 'click');
// VS Code shows the folder's name: a project keeps its own.
const target = task.project ? join(repository, 'out-test', 'demo', task.name) : join(repository, 'out-test', `demo-${task.name}`);
rmSync(target, { recursive: true, force: true });
if (task.project) console.log(`Getting ${task.project} from just before the fix, and setting up its tests ...`);
prepareTask(task, target);
const opened = spawnSync('code', ['--new-window', `--extensionDevelopmentPath=${repository}`, target, '--goto', `${join(target, ...task.file.split('/'))}${task.lines ? `:${task.lines[0]}` : ''}`], { stdio: 'inherit' });
if (opened.error) throw new Error('The code command was not found. In VS Code: Cmd+Shift+P, "Shell Command: Install code command in PATH".', { cause: opened.error });
console.log(`Fresh copy: ${target}\n\nPaste this into the Forge sidebar:\n\n${task.request}\n\nThe test command is: ${task.check}${task.see ? `\nTo see the bug yourself, in the VS Code terminal: ${task.see}` : ''}`);

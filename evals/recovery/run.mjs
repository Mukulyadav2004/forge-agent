// How often does a real model recover? Runs tasks N times without a window and writes a table and one trace per run.
//   export GEMINI_API_KEY=...
//   pnpm run eval:recovery --model google-gemini/gemini-3-5-flash-lite --task fares --runs 5
//   pnpm run eval:recovery --dry-run            a scripted agent instead of a model: no key, no cost
//   --before <git ref>                          also run that older version of Forge on the same tasks
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { scripts } from './agents.mjs';
import { addProvider, bundleExtension, prepareWorkspace, repository, runForge, startHarness } from './lib/forge.mjs';
import { startScriptedModel } from './lib/scripted-model.mjs';
import { measure, table } from './measure.mjs';

const { values } = parseArgs({ options: {
  model: { type: 'string' }, provider: { type: 'string', default: 'examples/model-provider.gemini.json' }, task: { type: 'string', multiple: true }, runs: { type: 'string', default: '3' },
  before: { type: 'string' }, rpm: { type: 'string', default: '12' }, 'max-requests': { type: 'string', default: '200' }, reviewer: { type: 'string', default: 'trusting' }, 'dry-run': { type: 'boolean', default: false },
} });
if (!values.model && !values['dry-run']) throw new Error('Pass --model provider/model, for example google-gemini/gemini-3-5-flash-lite, or try --dry-run first.');
const tasksFolder = fileURLToPath(new URL('./tasks/', import.meta.url));
const tasks = values.task ?? readdirSync(tasksFolder).sort();
const [runs, rpm, maxRequests] = [Number(values.runs), Number(values.rpm), Number(values['max-requests'])];
const folder = join(repository, 'out-test', 'recovery', new Date().toISOString().replace(/[:.]/gu, '-').slice(0, 19));
mkdirSync(folder, { recursive: true });
const pause = seconds => new Promise(resolve => setTimeout(resolve, seconds * 1000));
const git = args => spawnSync('git', args, { cwd: repository, encoding: 'utf8' }).stdout.trim();
const commit = ref => git(['rev-parse', '--short', ref]) || ref;

const versions = [...(values.before ? [{ name: `before (${commit(values.before)})`, bundle: await bundleExtension({ ref: values.before }) }] : []), { name: `now (${commit('HEAD')}${git(['status', '--porcelain', '--', 'src']) ? ' with changes' : ''})`, bundle: await bundleExtension() }];
console.log('Starting a private copy of the harness ...');
const harness = await startHarness();
const scripted = values['dry-run'] ? await startScriptedModel(scripts) : undefined;
const rows = [];
let spent = 0, stopped = '';
try {
  await addProvider(harness.baseUrl, scripted?.provider ?? values.provider);
  const model = scripted ? 'scripted/recovers' : values.model;
  const known = (await (await fetch(`${harness.baseUrl}/api/v1/models`)).json()).data.map(item => item.name);
  if (!known.includes(model)) throw new Error(`${model} is not in ${values.provider}. Models there: ${known.join(', ')}`);
  console.log(`Model ${model} · ${tasks.length} task(s) × ${runs} run(s) × ${versions.length} version(s) · at most ${maxRequests} model requests, ${rpm} a minute\n`);
  // Versions take turns, so a slow or rate-limited hour does not hit only one of them.
  outer: for (let number = 1; number <= runs; number++) for (const name of tasks) for (const version of versions) {
    if (spent >= maxRequests) { stopped = `Stopped at ${spent} model requests (--max-requests ${maxRequests}).`; break outer; }
    const task = JSON.parse(readFileSync(join(tasksFolder, name, 'task.json'), 'utf8'));
    const workspace = prepareWorkspace(join(tasksFolder, name, 'workspace'));
    const run = await runForge({ bundle: version.bundle, baseUrl: harness.baseUrl, model, workspace, request: task.request, reviewer: values.reviewer });
    const facts = measure({ run, workspace, task, hiddenFolder: join(tasksFolder, name, 'hidden') });
    rmSync(workspace, { recursive: true, force: true });
    const row = { task: name, run: number, version: version.name, model, ...facts };
    rows.push(row); spent += facts.requests;
    writeFileSync(join(folder, `${name}-${number}-${version.name.split(' ')[0]}.json`), JSON.stringify({ ...row, request: task.request, attempts: run.activity.filter(entry => entry.kind === 'attempt'), messages: run.messages, activity: run.activity, diff: run.diff }, null, 2));
    const label = facts.interrupted ? `cut short: ${facts.problem}` : facts.right ? (facts.firstTry ? 'right on the first try' : `recovered on attempt ${facts.attempts}`) : `wrong after ${facts.attempts} attempt(s)${facts.saidDone ? ', but said done' : ''}`;
    console.log(`${name} ${number}/${runs}  ${version.name.padEnd(18)} ${label.padEnd(40)} hidden tests ${facts.hidden ? 'pass' : 'fail'} · ${facts.requests} requests · ${facts.seconds} s`);
    writeFileSync(join(folder, 'results.json'), JSON.stringify(rows, null, 2));
    if (!scripted) await pause(Math.max(0, facts.requests / rpm * 60 - facts.seconds));
  }
} finally { scripted?.stop(); harness.stop(); }
const summary = `${values['dry-run'] ? 'Dry run with a scripted agent: these numbers say nothing about a model.\n\n' : ''}Model ${rows[0]?.model ?? values.model}, ${new Date().toLocaleDateString('en-CA')}, simulated user: ${values.reviewer === 'trusting' ? 'approves everything Forge lets through' : 'denies edits that Forge marks as changing the tests'}.\n\n${table(rows)}\n${stopped ? `\n${stopped}\n` : ''}`;
writeFileSync(join(folder, 'summary.md'), summary);
console.log(`\n${summary}\nEvery run, with its messages and diff: ${folder}`);
process.exit(0);

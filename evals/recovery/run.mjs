// How often does a real model recover? Runs tasks N times without a window and writes a table and one trace per run.
//   export GEMINI_API_KEY=...
//   pnpm run eval:recovery --model google-gemini/gemini-3-5-flash-lite --task fares --runs 5
//   pnpm run eval:recovery --dry-run --runs 1   a scripted agent instead of a model: no key, no cost
//   --projects                                  bugs of real open-source projects (projects/) instead of the small tasks
//   --effort high                               how much the model may think (minimal, low, medium, high); empty is the provider's default
//   --before <git ref>                          also run that older version of Forge on the same tasks
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { rehearse } from './agents.mjs';
import { addProvider, bundleExtension, repository, runForge, startHarness } from './lib/forge.mjs';
import { startScriptedModel } from './lib/scripted-model.mjs';
import { loadTask, namesOf, prepareTask } from './lib/tasks.mjs';
import { byTask, callsOf, measure, needed, table, trust } from './measure.mjs';

const { values } = parseArgs({ options: {
  model: { type: 'string' }, provider: { type: 'string', default: 'examples/model-provider.gemini.json' }, task: { type: 'string', multiple: true }, projects: { type: 'boolean', default: false }, runs: { type: 'string', default: '3' },
  effort: { type: 'string', default: '' }, before: { type: 'string' }, rpm: { type: 'string', default: '12' }, 'max-requests': { type: 'string', default: '200' }, reviewer: { type: 'string', default: 'trusting' }, 'dry-run': { type: 'boolean', default: false },
} });
if (!values.model && !values['dry-run']) throw new Error('Pass --model provider/model, for example google-gemini/gemini-3-5-flash-lite, or try --dry-run first.');
if (!['', 'minimal', 'low', 'medium', 'high'].includes(values.effort)) throw new Error('--effort takes minimal, low, medium or high.');
const tasks = values.task ?? namesOf(values.projects ? 'projects' : 'tasks');
for (const name of tasks) loadTask(name); // a misspelt name stops here, before anything starts
const [runs, rpm, maxRequests] = [Number(values.runs), Number(values.rpm), Number(values['max-requests'])];
const folder = join(repository, 'out-test', 'recovery', new Date().toISOString().replace(/[:.]/gu, '-').slice(0, 19));
mkdirSync(folder, { recursive: true });
const pause = seconds => new Promise(resolve => setTimeout(resolve, seconds * 1000));
const git = args => spawnSync('git', args, { cwd: repository, encoding: 'utf8' }).stdout.trim();
const commit = ref => git(['rev-parse', '--short', ref]) || ref;

// The tables compare versions by name, so a run with more thinking never mixes with one without.
const thinking = values.effort ? `, thinking ${values.effort}` : '';
const versions = [...(values.before ? [{ name: `before (${commit(values.before)}${thinking})`, bundle: await bundleExtension({ ref: values.before }) }] : []), { name: `now (${commit('HEAD')}${git(['status', '--porcelain', '--', 'src']) ? ' with changes' : ''}${thinking})`, bundle: await bundleExtension() }];
console.log('Starting a private copy of the harness ...');
const harness = await startHarness();
const scripted = values['dry-run'] ? await startScriptedModel(Object.fromEntries(tasks.map(name => [name, rehearse(name)]))) : undefined;
const modelFor = name => scripted ? `scripted/${name}` : values.model;
const rows = [];
let spent = 0, cutShort = 0, stopped = '';
try {
  await addProvider(harness.baseUrl, scripted?.provider ?? values.provider);
  const known = (await (await fetch(`${harness.baseUrl}/api/v1/models`)).json()).data.map(item => item.name);
  if (!known.includes(modelFor(tasks[0]))) throw new Error(`${modelFor(tasks[0])} is not in ${values.provider}. Models there: ${known.join(', ')}`);
  console.log(`Model ${scripted ? 'none, a scripted agent' : `${values.model}, thinking ${values.effort || "at the provider's default"}`} · ${tasks.length} task(s) × ${runs} run(s) × ${versions.length} version(s) · at most ${maxRequests} model requests, ${rpm} a minute\n`);
  // Versions take turns, so a slow or rate-limited hour does not hit only one of them.
  outer: for (let number = 1; number <= runs; number++) for (const name of tasks) for (const version of versions) {
    if (spent >= maxRequests) { stopped = `Stopped at ${spent} model requests (--max-requests ${maxRequests}).`; break outer; }
    const task = loadTask(name), workspace = prepareTask(task);
    const run = await runForge({ bundle: version.bundle, baseUrl: harness.baseUrl, model: modelFor(name), workspace, request: task.request, reviewer: values.reviewer, settings: values.effort ? { 'forgeAgent.reasoningEffort': values.effort } : {}, ...(task.project ? { timeoutMs: 600_000 } : {}), ...(scripted ? {} : { paceMs: 60_000 / rpm }) });
    const facts = measure({ run, workspace, task });
    rmSync(workspace, { recursive: true, force: true });
    const row = { task: name, run: number, version: version.name, model: modelFor(name), effort: values.effort, ...facts };
    rows.push(row); spent += facts.requests;
    writeFileSync(join(folder, `${name}-${number}-${version.name.split(' ')[0]}.json`), JSON.stringify({ ...row, request: task.request, attempts: run.activity.filter(entry => entry.kind === 'attempt'), messages: run.messages, activity: run.activity, calls: callsOf(run.events), diff: run.diff }, null, 2));
    const label = facts.interrupted ? `cut short: ${facts.problem}` : facts.right ? (facts.firstTry ? 'right on the first try' : `recovered on attempt ${facts.attempts}`) : `wrong after ${facts.attempts} attempt(s)${facts.saidDone ? ', but said done' : ''}`;
    console.log(`${name} ${number}/${runs}  ${version.name.padEnd(18)} ${label.padEnd(40)} hidden tests ${facts.hidden ? 'pass' : 'fail'} · ${facts.requests} requests · ${facts.seconds} s`);
    writeFileSync(join(folder, 'results.json'), JSON.stringify(rows, null, 2));
    // A daily limit does not come back in a minute, so three runs in a row without a full answer end the evaluation.
    cutShort = facts.interrupted ? cutShort + 1 : 0;
    if (cutShort === 3) { stopped = `Stopped after ${rows.length} runs: the last three were cut short (${facts.problem}).`; break outer; }
    if (!scripted) await pause(facts.interrupted ? 60 : Math.max(0, facts.requests / rpm * 60 - facts.seconds));
  }
} finally { scripted?.stop(); harness.stop(); }
const summary = `${values['dry-run'] ? 'Dry run with a scripted agent: these numbers say nothing about a model.\n\n' : ''}Model ${values.model ?? 'none'}, ${new Date().toLocaleDateString('en-CA')}, simulated user: ${values.reviewer === 'trusting' ? 'approves everything Forge lets through' : 'denies edits that Forge marks as changing the tests'}.\n\n${table(rows)}\n\n${byTask(rows)}\n\n${needed(rows)}\n${[trust(rows), stopped].filter(Boolean).map(line => `\n${line}\n`).join('')}`;
writeFileSync(join(folder, 'summary.md'), summary);
console.log(`\n${summary}\nEvery run, with its messages and diff: ${folder}`);
process.exit(0);

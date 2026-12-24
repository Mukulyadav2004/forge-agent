// Runs Forge Agent without a window: a private copy of the harness, the real extension, and a model of your choice.
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
export const repository = join(here, '..', '..', '..');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Bundles src/extension.ts against the stand-in editor: the files as they are now, or those of a git ref, to compare two versions. */
export async function bundleExtension({ ref } = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'forge-eval-bundle-'));
  if (ref) {
    const unpacked = spawnSync('sh', ['-c', 'git archive --format=tar "$1" src | tar -x -C "$2"', 'sh', ref, folder], { cwd: repository, encoding: 'utf8' });
    if (unpacked.status !== 0) throw new Error(`Could not read ${ref} from git: ${unpacked.stderr}`);
  }
  const outfile = join(folder, 'extension.cjs');
  await build({ entryPoints: [join(ref ? folder : repository, 'src', 'extension.ts')], outfile, bundle: true, platform: 'node', format: 'cjs', target: 'node22', nodePaths: [join(repository, 'node_modules')], alias: { vscode: join(here, 'vscode.mjs') }, logLevel: 'error' });
  return outfile;
}

/** search_code runs the ripgrep that ships with VS Code; without a window, use the one on the PATH or inside VS Code. */
function editorRoot() {
  const onPath = name => spawnSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).stdout.trim();
  // The code command lives in <VS Code>/Contents/Resources/app/bin/code, whatever folder VS Code is installed in.
  const code = onPath('code');
  const names = [...(code.startsWith('/') ? [join(dirname(realpathSync(code)), '..')] : []), '/Applications/Visual Studio Code.app/Contents/Resources/app', join(homedir(), 'Applications/Visual Studio Code.app/Contents/Resources/app'), '/usr/share/code/resources/app'];
  const installed = names.find(name => existsSync(join(name, 'node_modules', '@vscode', 'ripgrep', 'bin', 'rg')));
  if (installed) return installed;
  const found = onPath('rg');
  if (!found.startsWith('/')) throw new Error('ripgrep was not found. Install the code command from VS Code, or run: brew install ripgrep');
  const root = mkdtempSync(join(tmpdir(), 'forge-eval-editor-'));
  mkdirSync(join(root, 'node_modules', '@vscode', 'ripgrep', 'bin'), { recursive: true });
  symlinkSync(found, join(root, 'node_modules', '@vscode', 'ripgrep', 'bin', 'rg'));
  return root;
}

async function freePort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  server.close(); await once(server, 'close');
  return port;
}

/** Starts the pinned local harness on a free port with a throwaway home, so your own instance, sessions and keys are not touched. */
export async function startHarness() {
  const port = await freePort();
  const home = mkdtempSync(join(tmpdir(), 'forge-eval-home-'));
  const cache = process.env.npm_config_cache ?? spawnSync('npm', ['config', 'get', 'cache'], { encoding: 'utf8' }).stdout.trim();
  const env = { ...process.env, PORT: String(port), HOME: home, ...(cache ? { npm_config_cache: cache } : {}) };
  for (const name of Object.keys(env)) if (name.startsWith('XDG_')) delete env[name];
  const child = spawn(process.execPath, [join(repository, 'scripts', 'trueforge-local.mjs')], { env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { log = (log + chunk).slice(-4000); });
  const stop = () => { try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already gone */ } rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); };
  process.once('exit', stop);
  const baseUrl = `http://127.0.0.1:${port}`;
  for (let waited = 0; waited < 180_000; waited += 500) { // the first start may download the harness
    if (child.exitCode !== null) throw new Error(`The harness did not start:\n${log}`);
    if (await fetch(`${baseUrl}/healthz`).then(response => response.ok, () => false)) return { baseUrl, stop };
    await pause(500);
  }
  stop();
  throw new Error(`The harness did not answer in three minutes:\n${log}`);
}

/** Registers a model provider: an example file whose ${NAME} placeholders come from your environment, or a manifest object. */
export async function addProvider(baseUrl, provider) {
  if (typeof provider === 'string') {
    const added = spawnSync(process.execPath, [join(repository, 'scripts', 'add-provider.mjs'), provider, baseUrl], { encoding: 'utf8' });
    if (added.status !== 0) throw new Error(/Error: (.*)/u.exec(added.stderr)?.[1] ?? added.stderr);
    return;
  }
  const response = await fetch(`${baseUrl}/api/v1/settings/model-providers`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ manifest: provider }) });
  if (!response.ok) throw new Error(`The harness refused the provider: ${response.status} ${await response.text()}`);
}

/** A clean copy of a task's workspace as its own git repository, so the final diff shows only the agent's work. */
export function prepareWorkspace(source, target = realpathSync(mkdtempSync(join(tmpdir(), 'forge-eval-work-')))) {
  cpSync(source, target, { recursive: true });
  const git = args => { const result = spawnSync('git', args, { cwd: target, encoding: 'utf8' }); if (result.status !== 0) throw new Error(result.stderr); };
  writeFileSync(join(target, '.gitignore'), '__pycache__/\n.venv/\n.pytest_cache/\n');
  git(['init', '-q']); git(['add', '-A']); git(['-c', 'user.name=Forge demo', '-c', 'user.email=demo@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Start']);
  return target;
}

/** What the harness recorded: every event of the session, and the model calls and tokens in them. */
async function recorded(baseUrl, sessionId) {
  const get = async path => (await fetch(`${baseUrl}/api/v1/sessions/${sessionId}${path}`)).json();
  const usage = { requests: 0, inputTokens: 0, outputTokens: 0, errors: [] };
  const events = new Map();
  if (!sessionId) return { usage: { ...usage, unfinished: 'the session never started' }, events: [] };
  const turns = [...(await get('/turns?limit=25')).data ?? []].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  for (const turn of turns) {
    const failed = turn.state?.status === 'error' ? String(turn.state.message ?? '').split('\n')[0].slice(0, 200) : undefined;
    if (failed) usage.errors.push(failed);
    usage.unfinished = failed; // Forge retries a temporary error in a new turn, so only an error in the last turn ended the run
    for (const item of (await get(`/turns/${turn.id}/events?limit=500`)).data ?? []) { const event = item.event ?? item; events.set(event.id ?? JSON.stringify(event), event); }
  }
  const sorted = [...events.values()].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  for (const event of sorted) if (event.type === 'model.message') { usage.requests++; usage.inputTokens += event.usage?.input_tokens ?? 0; usage.outputTokens += event.usage?.output_tokens ?? 0; }
  return { usage, events: sorted };
}

/** One request to the agent in a workspace. reviewer: 'trusting' approves whatever Forge lets through; 'careful' also reads its warnings. paceMs: least time between two approvals, for a limit per minute. */
export async function runForge({ bundle, baseUrl, model, workspace, request, settings = {}, reviewer = 'trusting', timeoutMs = 300_000, paceMs = 0 }) {
  const folder = mkdtempSync(join(tmpdir(), 'forge-eval-run-'));
  const result = join(folder, 'result.json'), config = join(folder, 'options.json');
  writeFileSync(config, JSON.stringify({ bundle, baseUrl, model, workspace, request, settings, reviewer, timeoutMs, paceMs, appRoot: editorRoot(), result }));
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT; // set when this runs inside "node --test"; the agent's own "node --test" would then run nothing and pass
  const child = spawn(process.execPath, [join(here, 'run-once.mjs'), config], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output = (output + chunk).slice(-4000); });
  const guard = setTimeout(() => child.kill('SIGKILL'), timeoutMs + 30_000);
  await once(child, 'close');
  clearTimeout(guard);
  if (!existsSync(result)) throw new Error(`The run did not finish:\n${output}`);
  const run = JSON.parse(readFileSync(result, 'utf8'));
  rmSync(folder, { recursive: true, force: true });
  return { ...run, ...await recorded(baseUrl, run.sessionId) };
}

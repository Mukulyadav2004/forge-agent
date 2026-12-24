// One agent run in its own process: loads the real extension, sends the request the way the sidebar does, plays the user
// who answers approvals, and writes down everything that user would have seen. Started by forge.mjs.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const options = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const editor = globalThis.forgeEditor = { workspace: options.workspace, appRoot: options.appRoot, settings: { 'forgeAgent.model': options.model, 'forgeAgent.baseUrl': options.baseUrl, ...options.settings }, provider: undefined, messages: [] };
const require = createRequire(import.meta.url);
const extension = require(options.bundle);
const file = path => ({ scheme: 'file', path, fsPath: path, query: '', toString: () => `file://${path}` });
const context = { extensionUri: file('/'), globalStorageUri: file(mkdtempSync(join(tmpdir(), 'forge-eval-storage-'))), subscriptions: [] };
extension.activate(context);

let send, state;
const statuses = [];
editor.provider.resolveWebviewView({
  webview: {
    options: {}, html: '', cspSource: '', asWebviewUri: uri => uri,
    postMessage: async message => { if (message.type === 'state') { state = structuredClone(message); if (statuses.at(-1) !== message.status) statuses.push(message.status); } return true; },
    onDidReceiveMessage: listener => { send = listener; return { dispose() {} }; },
  },
  onDidDispose: () => ({ dispose() {} }),
});
send({ type: 'ready' });

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const started = Date.now();
const decisions = [], questions = [];
/** trusting: approves whatever Forge lets through. careful: also denies an edit that Forge marks as changing the tests. */
const allows = text => options.reviewer !== 'careful' || !/^\*\*⚠ This edit changes (?:what the tests expect|the test file)/u.test(text);
const messages = Array.isArray(options.request) ? [...options.request] : [options.request];
let timedOut = false, approved = 0;
while (messages.length && !timedOut) {
  send({ type: 'send_message', text: messages.shift() });
  await pause(200);
  for (let quiet = 0; quiet < 8;) {
    if (Date.now() - started > options.timeoutMs) { timedOut = true; send({ type: 'cancel' }); await pause(1500); break; }
    await pause(50);
    if (state?.approval && !state.busy) {
      const text = state.messages.at(-1)?.text ?? '';
      const allow = allows(text);
      decisions.push({ allow, text });
      await pause(Math.max(0, approved + (options.paceMs ?? 0) - Date.now()));
      approved = Date.now();
      send({ type: 'approve', allow });
      await pause(100); quiet = 0;
    } else if (state?.questions.length && !state.busy) {
      const answers = state.questions.map(question => ({ toolCallId: question.toolCallId, choice: question.options.find(option => /fix the code|keep the test|test is (?:right|correct)/iu.test(option)) ?? question.options[0] }));
      questions.push(...state.questions.map((question, index) => ({ question: question.question, answer: answers[index].choice })));
      send({ type: 'answer_question', answers });
      await pause(100); quiet = 0;
    } else quiet = state && !state.busy ? quiet + 1 : 0;
  }
}
const git = args => spawnSync('git', args, { cwd: options.workspace, encoding: 'utf8', maxBuffer: 50_000_000 }).stdout;
git(['add', '--intent-to-add', '.']);
writeFileSync(options.result, JSON.stringify({
  seconds: Math.round((Date.now() - started) / 100) / 10, timedOut, decisions, questions, statuses,
  sessionId: statuses.map(status => /^Session (\S+) ·/u.exec(status)?.[1]).filter(id => id && id !== 'starting').at(-1),
  messages: state?.messages ?? [], activity: state?.activity ?? [], review: state?.review, diff: git(['diff']),
}, null, 2));
process.exit(0);

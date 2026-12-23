// A small stand-in for the VS Code API, so the real extension can run without a window. It covers only what src/ calls:
// files, documents, edits, settings and commands. Everything the recovery rules depend on (EditorBridge, EditService,
// AgentViewProvider, ForgeSession) is the shipped code. Not simulated: language-server errors, which are always empty.
import { readFileSync } from 'node:fs';
import { readdir, rm, stat, writeFile } from 'node:fs/promises';
import { basename, join, matchesGlob, relative, resolve, sep } from 'node:path';

/** Shared with run-once.mjs, which cannot import this module: it is bundled into the extension. */
const editor = globalThis.forgeEditor ??= { workspace: process.cwd(), appRoot: '', settings: {}, provider: undefined, messages: [] };
const none = () => undefined;

export class Disposable { constructor(run) { this.run = run; } dispose() { this.run?.(); } }
export class EventEmitter {
  constructor() { this.listeners = new Set(); this.event = listener => { this.listeners.add(listener); return new Disposable(() => this.listeners.delete(listener)); }; }
  fire(value) { for (const listener of [...this.listeners]) listener(value); }
  dispose() { this.listeners.clear(); }
}
export class Uri {
  constructor({ scheme, path, query = '' }) { this.scheme = scheme; this.path = path; this.query = query; }
  get fsPath() { return this.path; }
  toString() { return `${this.scheme}://${this.path}${this.query ? `?${this.query}` : ''}`; }
  static file(path) { return new Uri({ scheme: 'file', path: resolve(path) }); }
  static from(parts) { return new Uri(parts); }
  static parse(text) { const [, scheme, path, query] = /^([a-z-]+):\/\/([^?]*)(?:\?(.*))?$/u.exec(text) ?? []; return new Uri({ scheme, path, query }); }
  static joinPath(uri, ...parts) { return new Uri({ scheme: uri.scheme, path: join(uri.path, ...parts) }); }
}
export class Position { constructor(line, character) { this.line = line; this.character = character; } }
export class Range { constructor(start, end) { this.start = start; this.end = end; } }
export class RelativePattern { constructor(base, pattern) { this.base = base; this.pattern = pattern; } }
export class CancellationTokenSource { constructor() { this.token = { isCancellationRequested: false }; } cancel() { this.token.isCancellationRequested = true; } dispose() {} }
export class WorkspaceEdit { constructor() { this.changes = []; } replace(uri, _range, text) { this.changes.push({ uri, text }); } deleteFile(uri) { this.changes.push({ uri }); } }
export class TabInputTextDiff {}
export const EndOfLine = { LF: 1, CRLF: 2 };
export const DiagnosticSeverity = { Error: 0, Warning: 1, Information: 2, Hint: 3 };
export const ConfigurationTarget = { Global: 1, Workspace: 2, WorkspaceFolder: 3 };
export const StatusBarAlignment = { Left: 1, Right: 2 };

const documents = new Map();
const readText = path => readFileSync(path, 'utf8').replace(/^\uFEFF/u, '');
class Document {
  constructor(uri) { this.uri = uri; this.version = 1; this.isDirty = false; this.isClosed = false; this.text = readText(uri.fsPath); }
  get eol() { return this.text.includes('\r\n') ? EndOfLine.CRLF : EndOfLine.LF; }
  get lineCount() { return this.text.split('\n').length; }
  /** VS Code reloads an unchanged document when its file changes on disk. */
  refresh() {
    if (this.isDirty) return;
    try { const text = readText(this.uri.fsPath); if (text !== this.text) { this.text = text; this.version++; } }
    catch { this.isClosed = true; documents.delete(this.uri.toString()); }
  }
  getText() { return this.text; }
  positionAt() { return new Position(0, 0); }
  async save() { await writeFile(this.uri.fsPath, this.text); this.isDirty = false; return true; }
}
const asRelative = target => { const path = typeof target === 'string' ? target : target.fsPath; const inside = relative(editor.workspace, path); return inside.startsWith('..') ? path : inside.split(sep).join('/'); };
async function files(folder) {
  const found = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (entry.isDirectory()) { if (!['node_modules', '.git', '__pycache__', '.venv', 'venv'].includes(entry.name)) found.push(...await files(join(folder, entry.name))); }
    else if (entry.isFile()) found.push(join(folder, entry.name));
  }
  return found;
}

export const workspace = {
  isTrusted: true,
  get name() { return basename(editor.workspace); },
  get workspaceFolders() { return [{ uri: Uri.file(editor.workspace), name: basename(editor.workspace), index: 0 }]; },
  get textDocuments() { for (const document of [...documents.values()]) document.refresh(); return [...documents.values()]; },
  getConfiguration: section => ({ get: (key, fallback) => editor.settings[`${section}.${key}`] ?? fallback, inspect: none, update: async (key, value) => { editor.settings[`${section}.${key}`] = value; } }),
  openTextDocument: async uri => { const key = uri.toString(); const open = documents.get(key); if (open) { open.refresh(); return open; } const document = new Document(uri); documents.set(key, document); return document; },
  applyEdit: async edit => {
    for (const { uri, text } of edit.changes) {
      if (text === undefined) { await rm(uri.fsPath); documents.delete(uri.toString()); continue; }
      const document = documents.get(uri.toString()); document.text = text; document.version++; document.isDirty = true;
    }
    return true;
  },
  findFiles: async (include, _exclude, limit = Infinity) => (await files(editor.workspace)).filter(path => matchesGlob(asRelative(path), typeof include === 'string' ? include : include.pattern)).slice(0, limit).map(path => Uri.file(path)),
  asRelativePath: asRelative,
  fs: { stat: uri => stat(uri.fsPath) },
  registerTextDocumentContentProvider: () => new Disposable(),
  getWorkspaceFolder: none,
};
const say = async message => { editor.messages.push(message); };
export const window = {
  activeTextEditor: undefined, tabGroups: { all: [], close: async () => true },
  showTextDocument: async () => ({}), showErrorMessage: say, showInformationMessage: say, showWarningMessage: say, showQuickPick: none, showInputBox: none,
  createStatusBarItem: () => ({ show: none, dispose: none }),
  registerWebviewViewProvider: (_id, provider) => { editor.provider = provider; return new Disposable(); },
};
export const languages = { getDiagnostics: () => [], onDidChangeDiagnostics: () => new Disposable() };
export const commands = { registerCommand: () => new Disposable(), executeCommand: async () => undefined };
export const env = { get appRoot() { return editor.appRoot; }, clipboard: { writeText: async () => undefined, readText: async () => '' } };

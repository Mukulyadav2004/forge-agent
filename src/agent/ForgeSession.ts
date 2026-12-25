import { TrueForge } from '@truefoundry/trueforge-sdk';
import type { TrueForgeApi } from '@truefoundry/trueforge-sdk';
import { agentInstructions } from './instructions';
import definition from './forge-agent.json';
import { existsSync } from 'node:fs';
import { environmentInstructions, findGitRoot, modelIdentity } from '../context/environment';
import { SessionTrace } from '../observability/events';
import type { SessionEvent } from '../observability/events';

/** Model failures arrive as turn.done with status "error" and a message such as "[Model Error] Request failed (429): …". */
export function classifyModelError(message: string): { transient: boolean; summary: string; stepLimit: boolean; retryAfterSeconds?: number } {
  const summary = message.replace(/^\[Model Error\]\s*/u, '').split('\n')[0]?.trim().slice(0, 240) || 'The model request failed.';
  // Rate limits, timeouts, server errors and network failures can pass; bad keys, missing models and bad requests will not.
  const transient = /\((?:408|409|425|429|5\d\d)\)/u.test(message) || /ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|fetch failed|cannot connect|timed? ?out|unreachable|overloaded|temporarily/iu.test(message);
  // TrueForge ends a turn this way when the agent used every allowed step; another model would not help.
  const stepLimit = /iteration limit/iu.test(message);
  // Providers often say how long to wait, e.g. Google's "Please retry in 42.09s" for a per-minute limit.
  const hint = /retry (?:in|after) (\d+(?:\.\d+)?) ?s/iu.exec(message);
  return { transient: transient && !stepLimit, summary, stepLimit, ...(hint ? { retryAfterSeconds: Math.ceil(Number(hint[1])) } : {}) };
}

/** The full spec TrueForge receives: src/agent/forge-agent.json plus the model, the window's editor MCP server and the instructions. */
export function agentSpec(options: { model: string; connector?: string; reasoningEffort?: string; approveEdits?: boolean; projectInstructions?: string; environment?: string; compactionTokens?: number }): TrueForgeApi.AgentSpec {
  // forgeAgent.saveOnApprove (default on): TrueForge pauses on every propose_edit and write_file so the user reviews the diff before it is saved.
  // Off: propose_edit only stages a diff, and the user applies it later in Review changes.
  const editorServer = { ...definition.editorServer, requireApprovalForTools: definition.editorServer.requireApprovalForTools.filter(tool => options.approveEdits !== false || (tool !== 'propose_edit' && tool !== 'write_file')) };
  return {
    // parallelToolCalls: the model may request several independent reads and searches in one response (one round trip).
    model: { name: options.model, params: { parallelToolCalls: true, ...(options.reasoningEffort ? { reasoningEffort: options.reasoningEffort } : {}) } },
    // Our prompt, then the model's identity, the workspace's AGENTS.md or CLAUDE.md, and the <env> block (opencode's order).
    instructions: [agentInstructions, modelIdentity(options.model), options.projectInstructions?.trim(), options.environment?.trim()].filter(Boolean).join('\n\n'),
    // JSON imports widen literals such as "input_tokens" to string; TrueForge validates the spec when the session is created.
    // Compaction: with no trigger TrueForge compacts at 80% of the configured model's context window (50k tokens if
    // unknown); it accepts no ratio, only that default or a fixed count. forgeAgent.compactionTokens sets a fixed count.
    config: (options.compactionTokens && options.compactionTokens > 0
      ? { ...definition.config, contextManagement: { compaction: { enabled: true, trigger: { type: 'input_tokens', value: Math.round(options.compactionTokens) } } } }
      : definition.config) as TrueForgeApi.RuntimeConfig,
    mcpServers: options.connector ? [{ name: options.connector, ...editorServer }] : [],
  };
}

function createClient(baseUrl: string): TrueForge {
  const url = new URL(baseUrl);
  if (url.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw new Error('Use the local TrueForge HTTP URL.');
  return new TrueForge({ baseUrl, maxRetries: 0, timeoutInSeconds: 600 });
}

export async function listModelNames(options: { baseUrl: string }): Promise<string[]> {
  const response = await createClient(options.baseUrl).models.list({ timeoutInSeconds: 15 });
  return response.data.map(model => model.name);
}

export class ForgeSession {
  static observe: (event: SessionEvent) => void = () => undefined;
  private readonly trace: SessionTrace;
  private readonly client: TrueForge;
  private sessionId: string | undefined;
  private turnId: string | undefined;
  private lastEventId: string | undefined;
  private paused = false;
  private cancelled = false;
  constructor(private readonly options: { baseUrl: string; model: string; connector: string; reasoningEffort?: string; approveEdits?: boolean; compactionTokens?: number; workspaceRoot?: string; projectInstructions?: string; editorManifest?: TrueForgeApi.RemoteMcpServerManifest; onEvent: (event: TrueForgeApi.TurnStreamingEvent) => void }) {
    this.trace = new SessionTrace({ model: options.model, sink: event => ForgeSession.observe(event) });
    this.client = createClient(options.baseUrl);
    if (!/^[^/\s]+\/\S+$/u.test(options.model)) {
      throw new Error('Use the full provider/model name. Click Select model or run Forge: Select Model to choose a configured model.');
    }
  }
  private lastGoodTurnId: string | undefined;
  /** The latest turn of the current request in which the model replied: its history holds work worth keeping. */
  private workedTurnId: string | undefined;
  get id(): string | undefined { return this.sessionId; }
  get model(): string { return this.options.model; }
  get awaitingApproval(): boolean { return this.paused; }
  /** The model failed in the middle of a turn, after replies and tool calls that are still in the session. */
  get canResume(): boolean { return this.workedTurnId !== undefined; }
  /** retry: repeat a request whose turn failed, without that turn. resume: go on after the failed turn, so the model still knows what it read, changed and tested. */
  async send(input: TrueForgeApi.CreateTurnSessionsStreamRequest['input'], options: { retry?: boolean; resume?: boolean } = {}): Promise<void> {
    if (this.paused) throw new Error('Approve, deny or cancel the pending tool request before sending another message.');
    const previous = options.resume ? this.workedTurnId : options.retry ? this.lastGoodTurnId ?? 'none' : undefined;
    if (!options.resume) this.workedTurnId = undefined;
    this.turnId = undefined; this.lastEventId = undefined;
    this.trace.begin();
    try { await this.sendTurn(input, previous); }
    catch (error) { this.trace.fail(); throw error; }
    finally { if (!this.paused) this.trace.finish(); }
  }
  /** Resumes a turn paused on ask_user_question. Each event is the option the user picked. */
  async respond(events: TrueForgeApi.UserToolResponseInputEvent[]): Promise<void> {
    if (!this.sessionId || !this.turnId || !this.paused || !events.length) throw new Error('No paused TrueForge turn is waiting for an answer.');
    this.cancelled = false;
    try {
      await this.client.sessions.createTurnEvents(this.sessionId, this.turnId, { events });
      if (this.cancelled) { if (this.paused) { this.paused = false; this.trace.abandoned(); } return; }
      this.paused = false;
      const stream = await this.client.sessions.subscribeToTurn(this.sessionId, this.turnId, { afterEventId: this.lastEventId });
      await this.readStream(stream);
    } catch (error) {
      if (this.paused) ForgeSession.observe({ ts: new Date().toISOString(), taskId: this.sessionId, sessionId: this.sessionId, turnId: this.turnId, event: 'error', outcome: 'error', errorType: 'RequestError', message: 'TrueForge operation failed; details omitted.' });
      else this.trace.fail();
      throw error;
    }
    finally { if (!this.paused) this.trace.finish(); }
  }
  async approve(events: TrueForgeApi.UserToolApprovalInputEvent[]): Promise<void> {
    if (!this.sessionId || !this.turnId || !this.paused || !events.length) throw new Error('No paused TrueForge turn is available for approval.');
    this.cancelled = false;
    try {
      await this.client.sessions.createTurnEvents(this.sessionId, this.turnId, { events });
      if (this.cancelled) { if (this.paused) { this.paused = false; this.trace.abandoned(); } return; }
      this.paused = false;
      const stream = await this.client.sessions.subscribeToTurn(this.sessionId, this.turnId, { afterEventId: this.lastEventId });
      await this.readStream(stream);
    } catch (error) {
      if (this.paused) ForgeSession.observe({ ts: new Date().toISOString(), taskId: this.sessionId, sessionId: this.sessionId, turnId: this.turnId, event: 'error', outcome: 'error', errorType: 'RequestError', message: 'TrueForge operation failed; details omitted.' });
      else this.trace.fail();
      throw error;
    }
    finally { if (!this.paused) this.trace.finish(); }
  }
  /** Continues this session on another model; PATCH replaces the whole spec, so the full spec is sent again. */
  async switchModel(model: string): Promise<void> {
    if (!/^[^/\s]+\/\S+$/u.test(model)) throw new Error('Use the full provider/model name for forgeAgent.fallbackModel.');
    if (this.paused) throw new Error('Answer the pending approval before switching models.');
    if (this.sessionId) await this.client.sessions.update(this.sessionId, { agent: { spec: this.spec(model) } });
    this.options.model = model;
  }
  private spec(model: string): TrueForgeApi.AgentSpec {
    return agentSpec({ model, connector: this.options.editorManifest?.name ?? this.options.connector, reasoningEffort: this.options.reasoningEffort, approveEdits: this.options.approveEdits, compactionTokens: this.options.compactionTokens, projectInstructions: this.options.projectInstructions, environment: this.environment() });
  }
  /** Date, working directory, git and platform, computed whenever the spec is sent (a new session or a model switch). */
  private environment(): string {
    const root = this.options.workspaceRoot;
    let gitRoot: string | undefined;
    try { gitRoot = root ? findGitRoot(root, existsSync) : undefined; } catch { gitRoot = undefined; }
    return environmentInstructions({ date: new Date(), workspaceRoot: root, gitRoot, platform: process.platform });
  }
  private async sendTurn(input: TrueForgeApi.CreateTurnSessionsStreamRequest['input'], previousTurnId?: string): Promise<void> {
    this.cancelled = false;
    if (!this.sessionId) {
      if (this.options.editorManifest) {
        await this.client.settings.mcpServers.createOrUpdate({ manifest: this.options.editorManifest }, { timeoutInSeconds: 15 });
      }
      if (this.cancelled) { this.trace.abandoned(); return; }
      const response = await this.client.sessions.create({ agent: { spec: this.spec(this.options.model) } });
      this.sessionId = response.data.id;
      this.trace.created(this.sessionId);
    }
    if (this.cancelled) { this.trace.abandoned(); return; }
    const stream = await this.client.sessions.createTurnStream(this.sessionId, { input, ...(previousTurnId ? { previousTurnId } : {}) });
    await this.readStream(stream);
  }
  private async readStream(stream: AsyncIterable<TrueForgeApi.TurnStreamingEvent>): Promise<void> {
    for await (const event of stream) {
      if (event.type === 'turn.created') this.turnId = event.turnId;
      if (event.type === 'model.message' && event.threadId === 'main') this.workedTurnId = this.turnId;
      if (event.type === 'turn.done' && event.state.status === 'done') this.lastGoodTurnId = this.turnId;
      this.lastEventId = event.id;
      this.paused = event.type === 'turn.update' && event.state.status === 'paused';
      this.trace.stream(event);
      this.options.onEvent(event);
      // A pause keeps the server turn alive; release this reader so the UI can answer it.
      if (this.paused || event.type === 'turn.done') return;
    }
  }
  async cancel(): Promise<void> {
    const complete = this.trace.cancellation();
    const wasPaused = this.paused;
    this.cancelled = true;
    try {
      if (this.sessionId) await this.client.sessions.cancel(this.sessionId);
      if (wasPaused && this.paused) { this.paused = false; this.trace.abandoned(); }
      complete(this.sessionId ? 'accepted' : 'local');
    } catch (error) { complete('error'); throw error; }
  }
}

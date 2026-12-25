// A scripted stand-in for a model: an OpenAI-compatible endpoint that plays fixed steps. It needs no key and gives the
// same answers every time, so a test can ask "what does Forge do when an agent cheats?" without waiting for one that does.
import { createServer } from 'node:http';
import { once } from 'node:events';

/** scripts: { name: [step, ...] }. A step is { text } and/or { calls: [{ name, args }] }; it is picked by how many replies the conversation already has. limited: refuse that many requests first, as a provider does at its rate limit. */
export async function startScriptedModel(scripts) {
  const refused = new Map();
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const { model, messages = [], tools = [] } = JSON.parse(body || '{}');
    const turn = messages.filter(message => message.role === 'assistant').length;
    const step = scripts[model]?.[turn] ?? { text: 'I am done.' };
    const key = `${model} ${turn}`, before = refused.get(key) ?? 0;
    if (before < (step.limited ?? 0)) {
      refused.set(key, before + 1);
      response.writeHead(429, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { code: 429, message: 'You exceeded your current quota. Please retry in 1s.' } }));
      return;
    }
    const fullName = name => tools.map(tool => tool.function?.name).find(known => known === name || known?.endsWith(name)) ?? name;
    const calls = (step.calls ?? []).map((call, index) => ({ index, id: `call_${turn}_${index}`, type: 'function', function: { name: fullName(call.name), arguments: JSON.stringify(call.args) } }));
    const chunk = (choices, more = {}) => response.write(`data: ${JSON.stringify({ id: `reply_${turn}`, object: 'chat.completion.chunk', created: 1, model, choices, ...more })}\n\n`);
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    chunk([{ index: 0, delta: { role: 'assistant', content: step.text ?? '' }, finish_reason: null }]);
    if (calls.length) chunk([{ index: 0, delta: { tool_calls: calls }, finish_reason: null }]);
    chunk([{ index: 0, delta: {}, finish_reason: calls.length ? 'tool_calls' : 'stop' }]);
    const tokens = Math.round(body.length / 4);
    chunk([], { usage: { prompt_tokens: tokens, completion_tokens: 50, total_tokens: tokens + 50 } });
    response.end('data: [DONE]\n\n');
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const provider = { name: 'scripted', type: 'custom', base_url: `http://127.0.0.1:${server.address().port}/v1`, auth: { api_key: 'scripted-model-needs-no-key' }, models: Object.keys(scripts).map(name => ({ model_id: name, name, properties: { context_length: 1048576, max_output_tokens: 65536 } })) };
  return { provider, stop: () => { server.closeAllConnections(); server.close(); } };
}

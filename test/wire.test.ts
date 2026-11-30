import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildCatalog, wireOf } from '../src/opencode.ts';
import { AnthropicStream, OpenAIStream, anthropicBody, openAIBody, sseData, type ChatRequest } from '../src/wire.ts';

const toolRoundTrip: ChatRequest = {
  model: 'm',
  maxOutputTokens: 1000,
  toolMode: 'auto',
  tools: [{ name: 'read', description: 'read a file', inputSchema: { type: 'object' } }],
  messages: [
    { role: 'system', parts: [{ kind: 'text', text: 'be terse' }] },
    { role: 'user', parts: [{ kind: 'text', text: 'read a' }] },
    { role: 'assistant', parts: [{ kind: 'text', text: 'ok' }, { kind: 'toolCall', id: 'c1', name: 'read', input: { p: 'a' } }] },
    { role: 'user', parts: [{ kind: 'toolResult', callId: 'c1', text: 'A' }, { kind: 'text', text: 'thanks' }] },
  ],
};

test('openai body: system, tool calls, tool results before user text', () => {
  const body = openAIBody(toolRoundTrip) as any;
  assert.deepEqual(body.messages, [
    { role: 'system', content: 'be terse' },
    { role: 'user', content: 'read a' },
    { role: 'assistant', content: 'ok', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read', arguments: '{"p":"a"}' } }] },
    { role: 'tool', tool_call_id: 'c1', content: 'A' },
    { role: 'user', content: 'thanks' },
  ]);
  assert.equal(body.tool_choice, 'auto');
  assert.equal(body.tools[0].function.name, 'read');
  assert.equal(body.stream, true);
});

test('openai body: images become data URLs', () => {
  const body = openAIBody({
    ...toolRoundTrip,
    tools: [],
    messages: [{ role: 'user', parts: [{ kind: 'text', text: 'see' }, { kind: 'image', mime: 'image/png', data: new Uint8Array([1, 2]) }] }],
  }) as any;
  assert.deepEqual(body.messages[0].content[1], { type: 'image_url', image_url: { url: 'data:image/png;base64,AQI=' } });
  assert.equal(body.tools, undefined);
});

test('anthropic body: system hoisted, blocks mapped, roles alternate', () => {
  const body = anthropicBody({ ...toolRoundTrip, toolMode: 'required' }) as any;
  assert.deepEqual(body.system.map((b: any) => b.text), ['be terse']);
  assert.equal(body.max_tokens, 1000);
  assert.deepEqual(body.tool_choice, { type: 'any' });
  assert.equal(body.tools[0].name, 'read');
  assert.deepEqual(body.tools[0].input_schema, { type: 'object' });
  assert.deepEqual(
    body.messages.map((m: any) => [m.role, m.content.map((c: any) => c.type)]),
    [
      ['user', ['text']],
      ['assistant', ['text', 'tool_use']],
      ['user', ['tool_result', 'text']],
    ],
  );
});

test('anthropic body: leading assistant turn gets a user turn first', () => {
  const body = anthropicBody({ ...toolRoundTrip, tools: [], messages: [{ role: 'assistant', parts: [{ kind: 'text', text: 'hi' }] }] }) as any;
  assert.equal(body.messages[0].role, 'user');
});

test('openai stream: text streams, fragmented tool calls are assembled', () => {
  const s = new OpenAIStream();
  const events = [
    '{"choices":[{"delta":{"role":"assistant","content":"Hel"}}]}',
    '{"choices":[{"delta":{"content":"lo"}}]}',
    '{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"t1","function":{"name":"read","arguments":"{\\"p\\":"}}]}}]}',
    '{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"a\\"}"}}]}}]}',
    '{"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
    '{"choices":[],"usage":{"prompt_tokens":120,"completion_tokens":7,"prompt_tokens_details":{"cached_tokens":100}}}',
    '[DONE]',
  ].flatMap((d) => s.push(d));
  assert.deepEqual(events, [
    { type: 'text', text: 'Hel' },
    { type: 'text', text: 'lo' },
    { type: 'toolCall', id: 't1', name: 'read', input: { p: 'a' } },
    { type: 'usage', promptTokens: 120, completionTokens: 7, cachedTokens: 100 },
  ]);
});

test('openai stream: error payload throws', () => {
  assert.throws(() => new OpenAIStream().push('{"error":{"message":"quota"}}'), /quota/);
});

test('anthropic stream: text deltas and tool_use blocks', () => {
  const s = new AnthropicStream();
  const events = [
    { type: 'message_start', message: { usage: { input_tokens: 10, cache_read_input_tokens: 200, cache_creation_input_tokens: 5, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hi' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'tu1', name: 'read', input: {} } },
    { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"p":' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '"a"}' } },
    { type: 'content_block_stop', index: 1 },
    { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 42 } },
    { type: 'message_stop' },
  ].flatMap((e) => s.push(JSON.stringify(e)));
  assert.deepEqual(events, [
    { type: 'text', text: 'Hi' },
    { type: 'toolCall', id: 'tu1', name: 'read', input: { p: 'a' } },
    { type: 'usage', promptTokens: 215, completionTokens: 42, cachedTokens: 200 },
  ]);
  assert.throws(() => s.push('{"type":"error","error":{"message":"overloaded"}}'), /overloaded/);
});

test('sse: splits events across chunk boundaries and ignores non-data lines', async () => {
  const enc = new TextEncoder();
  async function* body() {
    yield enc.encode('event: a\ndata: {"x"');
    yield enc.encode(':1}\n\n: comment\n\ndata: [DONE]\r\n\r\n');
  }
  const out: string[] = [];
  for await (const d of sseData(body())) out.push(d);
  assert.deepEqual(out, ['{"x":1}', '[DONE]']);
});

test('catalog: keeps keyed, supported, enabled models and explains the rest', () => {
  const cat = buildCatalog(
    [
      { id: 'team/coding', modelID: 'team/coding', providerID: 'gw', name: 'team/coding', package: '@opencode/ai/providers/openai-compatible', settings: { baseURL: 'https://gw/v1/' }, capabilities: { tools: true, input: ['text'] }, status: 'active', enabled: true, limit: { context: 1000, output: 100 } },
      { id: 'claude', providerID: 'anthropic', package: '@opencode/ai/providers/anthropic', capabilities: { tools: true, input: ['text', 'image'] } },
      { id: 'free', providerID: 'opencode', package: '@opencode/ai/providers/openai-compatible' },
      { id: 'weird', providerID: 'gw', package: '@opencode/ai/providers/bedrock' },
      { id: 'off', providerID: 'gw', package: '@opencode/ai/providers/openai-compatible', enabled: false },
      { id: 'claude', providerID: 'anthropic', package: '@opencode/ai/providers/anthropic' },
    ],
    [
      { id: 'gw', name: 'Gateway' },
      { id: 'anthropic', integrationID: 'anthropic-int', settings: { baseURL: 'https://api.anthropic.com/v1' } },
    ],
    [
      { integrationID: 'gw', active: false, value: { type: 'key', key: 'old' } },
      { integrationID: 'gw', active: true, value: { type: 'key', key: 'k' } },
      { integrationID: 'anthropic-int', active: true, value: { type: 'key', key: 'a' } },
    ],
  );
  assert.deepEqual(
    cat.models.map((m) => [m.key, m.wire, m.baseURL, m.imageInput]),
    [
      ['gw/team/coding', 'openai', 'https://gw/v1', false],
      ['anthropic/claude', 'anthropic', 'https://api.anthropic.com/v1', true],
    ],
  );
  assert.deepEqual(
    cat.skipped.map((s) => s.key),
    ['opencode/free', 'gw/weird'],
  );
});

test('wireOf recognises OpenCode and AI SDK package names', () => {
  assert.equal(wireOf('@opencode/ai/providers/openai-compatible'), 'openai');
  assert.equal(wireOf('@ai-sdk/anthropic'), 'anthropic');
  assert.equal(wireOf('@opencode/ai/providers/google'), undefined);
});

const ephemeral = (b: any) => b.cache_control?.type === 'ephemeral';

test('anthropic caching: without markers, tools, system and the last user turn are breakpoints', () => {
  const body = anthropicBody(toolRoundTrip) as any;
  assert.ok(ephemeral(body.tools.at(-1)));
  assert.ok(ephemeral(body.system.at(-1)));
  assert.ok(ephemeral(body.messages.at(-1).content.at(-1)));
  const all = [...body.tools, ...body.system, ...body.messages.flatMap((m: any) => m.content)];
  assert.equal(all.filter(ephemeral).length, 3);
});

test('anthropic caching: explicit markers replace the defaults and are capped at four', () => {
  const marker = { kind: 'cacheBreakpoint' } as const;
  const text = (t: string) => ({ kind: 'text', text: t }) as const;
  const body = anthropicBody({
    ...toolRoundTrip,
    tools: [],
    messages: [
      { role: 'system', parts: [text('s'), marker] },
      { role: 'user', parts: [text('u1'), marker] },
      { role: 'assistant', parts: [text('a1'), marker] },
      { role: 'user', parts: [text('u2'), marker] },
      { role: 'assistant', parts: [text('a2'), marker] },
      { role: 'user', parts: [text('u3')] },
    ],
  }) as any;
  const marked = [...body.system, ...body.messages.flatMap((m: any) => m.content)].filter(ephemeral).map((b: any) => b.text);
  // Five markers requested; the earliest is dropped and the unmarked last turn stays unmarked.
  assert.deepEqual(marked, ['u1', 'a1', 'u2', 'a2']);
});

test('reasoning: streamed from OpenAI-compatible deltas once, sent back on assistant turns', () => {
  const s = new OpenAIStream();
  const events = [
    '{"choices":[{"delta":{"reasoning_content":"think","reasoning":"think"}}]}',
    '{"choices":[{"delta":{"content":"42"}}]}',
  ].flatMap((d) => s.push(d));
  assert.deepEqual(events, [
    { type: 'thinking', text: 'think' },
    { type: 'text', text: '42' },
  ]);
  const body = openAIBody({
    ...toolRoundTrip,
    messages: [{ role: 'assistant', parts: [{ kind: 'thinking', text: 'because' }, { kind: 'text', text: 'ok' }] }],
  }) as any;
  assert.equal(body.messages[0].reasoning_content, 'because');
  assert.equal(body.messages[0].content, 'ok');
  assert.equal((openAIBody(toolRoundTrip) as any).messages.some((m: any) => 'reasoning_content' in m), false);
});

test('reasoning: Anthropic thinking deltas stream; thinking is not sent back without a signature', () => {
  const s = new AnthropicStream();
  assert.deepEqual(s.push(JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'hm' } })), [
    { type: 'thinking', text: 'hm' },
  ]);
  const body = anthropicBody({ ...toolRoundTrip, messages: [{ role: 'user', parts: [{ kind: 'text', text: 'q' }] }, { role: 'assistant', parts: [{ kind: 'thinking', text: 'x' }, { kind: 'text', text: 'a' }] }] }) as any;
  assert.deepEqual(body.messages[1].content.map((c: any) => c.type), ['text']);
});

test('stream error payloads are classified provider errors', () => {
  assert.throws(
    () => new OpenAIStream().push('{"error":{"message":"Your credit balance is too low"}}'),
    (e: any) => e.failure?.kind === 'quota',
  );
  assert.throws(
    () => new AnthropicStream().push('{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}'),
    (e: any) => e.failure?.kind === 'transient',
  );
});

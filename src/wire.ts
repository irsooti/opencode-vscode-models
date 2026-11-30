// Pure translation between a provider-neutral conversation and the two wire
// formats OpenCode providers speak: OpenAI Chat Completions and Anthropic Messages.
// No `vscode` import, so it runs under plain Node tests.

import { ProviderError, classifyStreamFailure } from './errors.ts';

export type Part =
  | { kind: 'text'; text: string }
  | { kind: 'image'; mime: string; data: Uint8Array }
  | { kind: 'toolCall'; id: string; name: string; input: object }
  | { kind: 'toolResult'; callId: string; text: string }
  /** Model reasoning from an earlier assistant turn. */
  | { kind: 'thinking'; text: string }
  /** Prompt-cache breakpoint: everything up to the previous part may be cached. */
  | { kind: 'cacheBreakpoint' };

export interface Message {
  role: 'system' | 'user' | 'assistant';
  parts: Part[];
}

export interface Tool {
  name: string;
  description: string;
  inputSchema?: object;
}

export interface ChatRequest {
  model: string;
  messages: Message[];
  tools: Tool[];
  toolMode: 'auto' | 'required';
  maxOutputTokens: number;
}

export type ResponseEvent =
  | { type: 'text'; text: string }
  | { type: 'thinking'; text: string }
  | { type: 'toolCall'; id: string; name: string; input: object }
  /** Token accounting for the whole request; `promptTokens` includes cached tokens. */
  | { type: 'usage'; promptTokens: number; completionTokens: number; cachedTokens: number };

const b64 = (data: Uint8Array) => Buffer.from(data).toString('base64');
const textOf = (parts: Part[]) => parts.flatMap((p) => (p.kind === 'text' ? [p.text] : [])).join('\n');
const thinkingOf = (parts: Part[]) => parts.flatMap((p) => (p.kind === 'thinking' ? [p.text] : [])).join('');

// ---- OpenAI Chat Completions ------------------------------------------------

export function openAIBody(req: ChatRequest): object {
  const messages: object[] = [];
  for (const m of req.messages) {
    if (m.role === 'system') {
      messages.push({ role: 'system', content: textOf(m.parts) });
    } else if (m.role === 'assistant') {
      const calls = m.parts.flatMap((p) =>
        p.kind === 'toolCall'
          ? [{ id: p.id, type: 'function', function: { name: p.name, arguments: JSON.stringify(p.input) } }]
          : [],
      );
      const reasoning = thinkingOf(m.parts);
      messages.push({
        role: 'assistant',
        content: textOf(m.parts) || null,
        ...(calls.length ? { tool_calls: calls } : {}),
        // Reasoning models that interleave thinking with tool calls (DeepSeek, Kimi, ...)
        // expect their reasoning back. Sent only when the model produced some, so plain
        // OpenAI-compatible servers never see the field.
        ...(reasoning ? { reasoning_content: reasoning } : {}),
      });
    } else {
      // Tool results must directly follow the assistant turn that asked for them.
      for (const p of m.parts) if (p.kind === 'toolResult') messages.push({ role: 'tool', tool_call_id: p.callId, content: p.text });
      const content = m.parts.flatMap((p): Array<{ type: string; [k: string]: unknown }> =>
        p.kind === 'text'
          ? [{ type: 'text', text: p.text }]
          : p.kind === 'image'
            ? [{ type: 'image_url', image_url: { url: `data:${p.mime};base64,${b64(p.data)}` } }]
            : [],
      );
      if (content.length) messages.push({ role: 'user', content: content.every((c) => c.type === 'text') ? textOf(m.parts) : content });
    }
  }
  return {
    model: req.model,
    messages,
    stream: true,
    stream_options: { include_usage: true },
    ...(req.tools.length
      ? {
          tools: req.tools.map((t) => ({
            type: 'function',
            function: { name: t.name, description: t.description, parameters: t.inputSchema ?? { type: 'object', properties: {} } },
          })),
          tool_choice: req.toolMode === 'required' ? 'required' : 'auto',
        }
      : {}),
  };
}

/** Consumes OpenAI SSE `data:` payloads. Tool calls arrive in fragments and are emitted once complete. */
export class OpenAIStream {
  private readonly calls = new Map<number, { id: string; name: string; args: string }>();

  push(data: string): ResponseEvent[] {
    if (data === '[DONE]') return this.flush();
    const chunk = JSON.parse(data) as {
      error?: { message?: string };
      usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } } | null;
      choices?: Array<{
        delta?: {
          content?: string | null;
          // Reasoning arrives as `reasoning_content` (DeepSeek, LiteLLM) or `reasoning`
          // (OpenRouter); gateways often send both with the same text.
          reasoning_content?: string | null;
          reasoning?: string | null;
          tool_calls?: Array<{ index: number; id?: string; function?: { name?: string; arguments?: string } }>;
        };
        finish_reason?: string | null;
      }>;
    };
    if (chunk.error) throw new ProviderError(classifyStreamFailure(chunk.error.message ?? JSON.stringify(chunk.error)));
    const out: ResponseEvent[] = [];
    for (const choice of chunk.choices ?? []) {
      const reasoning = choice.delta?.reasoning_content ?? choice.delta?.reasoning;
      if (reasoning) out.push({ type: 'thinking', text: reasoning });
      if (choice.delta?.content) out.push({ type: 'text', text: choice.delta.content });
      for (const tc of choice.delta?.tool_calls ?? []) {
        const call = this.calls.get(tc.index) ?? { id: '', name: '', args: '' };
        if (tc.id) call.id = tc.id;
        if (tc.function?.name) call.name += tc.function.name;
        if (tc.function?.arguments) call.args += tc.function.arguments;
        this.calls.set(tc.index, call);
      }
      if (choice.finish_reason) out.push(...this.flush());
    }
    if (chunk.usage) {
      out.push({
        type: 'usage',
        promptTokens: chunk.usage.prompt_tokens ?? 0,
        completionTokens: chunk.usage.completion_tokens ?? 0,
        cachedTokens: chunk.usage.prompt_tokens_details?.cached_tokens ?? 0,
      });
    }
    return out;
  }

  private flush(): ResponseEvent[] {
    const out = [...this.calls.values()].map((c, i) => ({
      type: 'toolCall' as const,
      id: c.id || `call_${i}`,
      name: c.name,
      input: parseJson(c.args),
    }));
    this.calls.clear();
    return out;
  }
}

// ---- Anthropic Messages -----------------------------------------------------

const MAX_CACHE_BREAKPOINTS = 4;
const EPHEMERAL = { type: 'ephemeral' } as const;

type Block = { type: string; cache_control?: typeof EPHEMERAL; [key: string]: unknown };

export function anthropicBody(req: ChatRequest): object {
  const explicit = req.messages.some((m) => m.parts.some((p) => p.kind === 'cacheBreakpoint'));
  const system: Block[] = [];
  const turns: Array<{ role: 'user' | 'assistant'; content: Block[] }> = [];

  for (const m of req.messages) {
    const blocks: Block[] = [];
    for (const p of m.parts) {
      if (p.kind === 'cacheBreakpoint') {
        const prev = blocks.at(-1);
        if (prev) prev.cache_control = EPHEMERAL;
        continue;
      }
      const block = anthropicBlock(p, m.role);
      if (block) blocks.push(block);
    }
    if (!blocks.length) continue;
    if (m.role === 'system') {
      system.push(...blocks);
      continue;
    }
    const last = turns.at(-1);
    // Anthropic requires alternating roles.
    if (last?.role === m.role) last.content.push(...blocks);
    else turns.push({ role: m.role, content: blocks });
  }
  if (turns[0]?.role !== 'user') turns.unshift({ role: 'user', content: [{ type: 'text', text: '(continue)' }] });

  const tools: Block[] = req.tools.map((t) => ({
    type: 'custom',
    name: t.name,
    description: t.description,
    input_schema: t.inputSchema ?? { type: 'object', properties: {} },
  }));

  // Without explicit breakpoints from the caller, cache the stable prefix (tools and
  // system prompt) and the conversation so far: in agent mode every turn resends it.
  if (!explicit) {
    markLast(tools);
    markLast(system);
    const lastUser = turns.findLast((t) => t.role === 'user');
    if (lastUser) markLast(lastUser.content);
  }
  limitBreakpoints([tools, system, ...turns.map((t) => t.content)]);

  return {
    model: req.model,
    max_tokens: req.maxOutputTokens,
    stream: true,
    ...(system.length ? { system } : {}),
    messages: turns,
    ...(tools.length ? { tools, tool_choice: { type: req.toolMode === 'required' ? 'any' : 'auto' } } : {}),
  };
}

function anthropicBlock(p: Exclude<Part, { kind: 'cacheBreakpoint' }>, role: Message['role']): Block | undefined {
  switch (p.kind) {
    case 'text':
      return p.text ? { type: 'text', text: p.text } : undefined;
    case 'image':
      return role === 'system' ? undefined : { type: 'image', source: { type: 'base64', media_type: p.mime, data: b64(p.data) } };
    case 'toolCall':
      return { type: 'tool_use', id: p.id, name: p.name, input: p.input };
    case 'toolResult':
      return { type: 'tool_result', tool_use_id: p.callId, content: p.text || '(empty)' };
    case 'thinking':
      // Anthropic only accepts thinking blocks back with their signature, which the
      // chat history does not keep; the model works without them.
      return undefined;
  }
}

function markLast(blocks: Block[]): void {
  const last = blocks.at(-1);
  if (last) last.cache_control = EPHEMERAL;
}

/** Anthropic rejects more than four breakpoints; keep the last four in prompt order. */
function limitBreakpoints(groups: Block[][]): void {
  const marked = groups.flat().filter((b) => b.cache_control);
  for (const b of marked.slice(0, Math.max(0, marked.length - MAX_CACHE_BREAKPOINTS))) delete b.cache_control;
}

/** Consumes Anthropic SSE `data:` payloads. */
export class AnthropicStream {
  private readonly blocks = new Map<number, { id: string; name: string; json: string }>();
  private prompt = 0;
  private cached = 0;

  push(data: string): ResponseEvent[] {
    const e = JSON.parse(data) as {
      type: string;
      index?: number;
      content_block?: { type: string; id?: string; name?: string };
      delta?: { type?: string; text?: string; thinking?: string; partial_json?: string };
      error?: { message?: string };
      message?: { usage?: AnthropicUsage };
      usage?: AnthropicUsage;
    };
    switch (e.type) {
      case 'message_start': {
        // Anthropic splits input into uncached, cache-read and cache-write; the context holds all three.
        const u = e.message?.usage ?? {};
        this.cached = u.cache_read_input_tokens ?? 0;
        this.prompt = (u.input_tokens ?? 0) + this.cached + (u.cache_creation_input_tokens ?? 0);
        return [];
      }
      case 'message_delta':
        return e.usage?.output_tokens !== undefined
          ? [{ type: 'usage', promptTokens: this.prompt, completionTokens: e.usage.output_tokens, cachedTokens: this.cached }]
          : [];
      case 'error':
        throw new ProviderError(classifyStreamFailure(e.error?.message ?? 'Anthropic stream error'));
      case 'content_block_start':
        if (e.content_block?.type === 'tool_use') {
          this.blocks.set(e.index!, { id: e.content_block.id ?? '', name: e.content_block.name ?? '', json: '' });
        }
        return [];
      case 'content_block_delta':
        if (e.delta?.type === 'text_delta' && e.delta.text) return [{ type: 'text', text: e.delta.text }];
        if (e.delta?.type === 'thinking_delta' && e.delta.thinking) return [{ type: 'thinking', text: e.delta.thinking }];
        if (e.delta?.type === 'input_json_delta') {
          const block = this.blocks.get(e.index!);
          if (block) block.json += e.delta.partial_json ?? '';
        }
        return [];
      case 'content_block_stop': {
        const block = this.blocks.get(e.index!);
        if (!block) return [];
        this.blocks.delete(e.index!);
        return [{ type: 'toolCall', id: block.id, name: block.name, input: parseJson(block.json) }];
      }
      default:
        return [];
    }
  }
}

interface AnthropicUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

// ---- SSE ----------------------------------------------------------------------

/** Yields the `data:` payload of each server-sent event. */
export async function* sseData(body: AsyncIterable<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    let end: number;
    while ((end = buffer.search(/\r?\n\r?\n/)) !== -1) {
      const event = buffer.slice(0, end);
      buffer = buffer.slice(end).replace(/^\r?\n\r?\n/, '');
      const data = event
        .split(/\r?\n/)
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).replace(/^ /, ''))
        .join('\n');
      if (data) yield data;
    }
  }
}

function parseJson(s: string): object {
  if (!s.trim()) return {};
  try {
    const v: unknown = JSON.parse(s);
    return v && typeof v === 'object' ? v : { value: v };
  } catch {
    return { _raw: s };
  }
}

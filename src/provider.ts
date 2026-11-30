import * as vscode from 'vscode';
import { ProviderError, classifyHttpFailure, networkFailure, retryDelayMs, type ProviderFailure } from './errors.ts';
import type { Catalog, OpencodeClient, OpencodeModel } from './opencode.ts';
import {
  AnthropicStream,
  OpenAIStream,
  anthropicBody,
  openAIBody,
  sseData,
  type ChatRequest,
  type Message,
  type Part,
  type ResponseEvent,
} from './wire.ts';

interface ModelInfo extends vscode.LanguageModelChatInformation {
  readonly model: OpencodeModel;
}

/** Persists models that proved unable to chat, so they stay hidden across restarts. */
export interface UnusableStore {
  get(): Record<string, string>;
  set(value: Record<string, string>): Thenable<void>;
}

/**
 * Upper bound on the output we request. Huge budgets slow some providers down or are
 * rejected; the same number is subtracted from the context to advertise input room.
 */
const OUTPUT_CAP = 32_000;

// The class is a proposed API in the typings but exported unconditionally at runtime;
// Copilot Chat renders it as a collapsible "Thinking" block.
const ThinkingPart = (vscode as unknown as { LanguageModelThinkingPart?: new (value: string | string[]) => object })
  .LanguageModelThinkingPart;

type Usage = Extract<ResponseEvent, { type: 'usage' }>;

/** Exposes OpenCode's models in VS Code's model picker. */
export class OpencodeChatProvider implements vscode.LanguageModelChatProvider<ModelInfo> {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeLanguageModelChatInformation = this.changed.event;
  private readonly client: OpencodeClient;
  private readonly log: vscode.LogOutputChannel;
  private readonly unusable: UnusableStore;
  /** Real prompt tokens per estimated token, per model, learned from usage reports. */
  private readonly tokenRatio = new Map<string, number>();

  constructor(client: OpencodeClient, log: vscode.LogOutputChannel, unusable: UnusableStore) {
    this.client = client;
    this.log = log;
    this.unusable = unusable;
  }

  /** Ask VS Code to re-read the model list. */
  announce(): void {
    this.changed.fire();
  }

  /** Re-read OpenCode and give hidden models another chance. */
  async refresh(): Promise<void> {
    this.client.invalidate();
    await this.unusable.set({});
    this.announce();
  }

  /** What OpenCode offers and what the extension serves, hides or skips, for the status report. */
  async status(): Promise<{ catalog?: Catalog; error?: string; unusable: Record<string, string> }> {
    try {
      return { catalog: await this.client.catalog(), unusable: this.unusable.get() };
    } catch (err) {
      return { error: message(err), unusable: this.unusable.get() };
    }
  }

  async provideLanguageModelChatInformation(): Promise<ModelInfo[]> {
    let catalog: Catalog;
    try {
      catalog = await this.client.catalog();
    } catch (err) {
      this.log.error(`Could not read models from OpenCode: ${message(err)}`);
      return [];
    }
    const hidden = this.unusable.get();
    const models = catalog.models.filter((m) => !hidden[m.key]);
    this.log.info(`OpenCode models: ${models.map((m) => m.key).join(', ') || 'none'}`);
    for (const s of catalog.skipped) this.log.info(`Skipped ${s.key}: ${s.reason}`);
    for (const [key, reason] of Object.entries(hidden)) this.log.info(`Hidden ${key}: ${reason}`);
    return models.map((model) => {
      const output = Math.min(model.output, OUTPUT_CAP);
      return {
        model,
        id: model.key,
        name: model.name,
        family: model.modelID,
        version: model.providerID,
        detail: `OpenCode · ${model.providerName}`,
        tooltip: `${model.key} via OpenCode (${model.baseURL})`,
        maxInputTokens: Math.max(1, model.context - output),
        maxOutputTokens: output,
        capabilities: { toolCalling: model.tools, imageInput: model.imageInput },
      };
    });
  }

  async provideLanguageModelChatResponse(
    info: ModelInfo,
    messages: readonly vscode.LanguageModelChatRequestMessage[],
    options: vscode.ProvideLanguageModelChatResponseOptions,
    progress: vscode.Progress<vscode.LanguageModelResponsePart>,
    token: vscode.CancellationToken,
  ): Promise<void> {
    const { model } = info;
    const req: ChatRequest = {
      model: model.modelID,
      messages: messages.map(toMessage),
      tools: (options.tools ?? []).map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
      toolMode: options.toolMode === vscode.LanguageModelChatToolMode.Required ? 'required' : 'auto',
      maxOutputTokens: Math.min(model.output, OUTPUT_CAP),
    };
    const body = JSON.stringify(model.wire === 'anthropic' ? anthropicBody(req) : openAIBody(req));
    const estimated = estimateTokens(req.messages.flatMap((m) => m.parts));

    const abort = new AbortController();
    const sub = token.onCancellationRequested(() => abort.abort());
    const started = Date.now();
    const state = { emitted: false };
    let keyRefreshed = false;
    this.log.info(`→ ${model.key} (${req.messages.length} messages, ${req.tools.length} tools)`);
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          const usage = await this.stream(model, body, abort.signal, progress, state);
          if (usage && estimated > 0) this.tokenRatio.set(model.key, clamp(usage.promptTokens / estimated, 0.5, 3));
          this.log.info(
            `← ${model.key} in ${Date.now() - started}ms` +
              (usage ? ` (prompt ${usage.promptTokens}, completion ${usage.completionTokens}, cached ${usage.cachedTokens})` : ' (no usage reported)'),
          );
          return;
        } catch (err) {
          if (token.isCancellationRequested) return;
          const failure = err instanceof ProviderError ? err.failure : networkFailure(err);
          if (failure.kind === 'auth' && !keyRefreshed && !state.emitted) {
            // The key may have been rotated in OpenCode since we cached it.
            keyRefreshed = true;
            this.client.invalidate();
            continue;
          }
          // Once output reached the chat, a retry would duplicate it.
          const delay = state.emitted ? undefined : retryDelayMs(failure, attempt);
          if (delay === undefined) throw await this.surface(model, failure);
          this.log.warn(`${model.key}: ${failure.message} (${failure.kind}); retrying in ${delay}ms`);
          await sleep(delay, token);
          if (token.isCancellationRequested) return;
        }
      }
    } finally {
      sub.dispose();
    }
  }

  async provideTokenCount(info: ModelInfo, text: string | vscode.LanguageModelChatRequestMessage): Promise<number> {
    const estimate = typeof text === 'string' ? Math.ceil(text.length / 4) : estimateTokens(toMessage(text).parts);
    // No provider here exposes a tokenizer; scale the estimate by what the model's
    // usage reports said about earlier requests.
    return Math.ceil(estimate * (this.tokenRatio.get(info.model.key) ?? 1));
  }

  /** One HTTP attempt. Returns the usage report, if the provider sent one. */
  private async stream(
    model: OpencodeModel,
    body: string,
    signal: AbortSignal,
    progress: vscode.Progress<vscode.LanguageModelResponsePart>,
    state: { emitted: boolean },
  ): Promise<Usage | undefined> {
    const apiKey = await this.client.apiKey(model.providerID);
    const anthropic = model.wire === 'anthropic';
    const res = await fetch(`${model.baseURL}/${anthropic ? 'messages' : 'chat/completions'}`, {
      method: 'POST',
      signal,
      headers: {
        'content-type': 'application/json',
        ...(anthropic ? { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' } : { authorization: `Bearer ${apiKey}` }),
      },
      body,
    });
    if (!res.ok || !res.body) throw new ProviderError(classifyHttpFailure(res.status, await res.text(), res.headers));

    const parser = anthropic ? new AnthropicStream() : new OpenAIStream();
    let usage: Usage | undefined;
    for await (const data of sseData(res.body as unknown as AsyncIterable<Uint8Array>)) {
      for (const e of parser.push(data)) {
        if (e.type === 'usage') {
          usage = e;
          continue;
        }
        if (e.type === 'thinking') {
          if (!ThinkingPart) continue;
          progress.report(new ThinkingPart(e.text) as vscode.LanguageModelResponsePart);
        } else if (e.type === 'text') {
          progress.report(new vscode.LanguageModelTextPart(e.text));
        } else {
          progress.report(new vscode.LanguageModelToolCallPart(e.id, e.name, e.input));
        }
        state.emitted = true;
      }
    }
    if (usage) {
      // Copilot Chat drives the context-window indicator from a data part with mime
      // "usage" holding OpenAI-style counts (see its `ts.Usage` handling).
      progress.report(
        vscode.LanguageModelDataPart.json(
          {
            prompt_tokens: usage.promptTokens,
            completion_tokens: usage.completionTokens,
            total_tokens: usage.promptTokens + usage.completionTokens,
            prompt_tokens_details: { cached_tokens: usage.cachedTokens },
          },
          'usage',
        ),
      );
    }
    return usage;
  }

  /** Turns a final failure into the error the chat shows, hiding models that cannot chat. */
  private async surface(model: OpencodeModel, failure: ProviderFailure): Promise<Error> {
    const where = `${model.name} (${model.providerName})`;
    const reason = failure.message.replace(/[.\s]+$/, '');
    this.log.error(`${model.key}: ${failure.kind}${failure.status ? ` HTTP ${failure.status}` : ''}: ${failure.message}`);
    switch (failure.kind) {
      case 'unsupported-model':
        await this.unusable.set({ ...this.unusable.get(), [model.key]: failure.message });
        this.changed.fire();
        return vscode.LanguageModelError.NotFound(
          `${where} can't be used for chat: ${reason}. It is now hidden from the model picker; run "OpenCode: Refresh Models" to bring it back.`,
        );
      case 'auth':
        return vscode.LanguageModelError.NoPermissions(`${where} rejected the API key stored in OpenCode: ${reason}.`);
      case 'quota':
      case 'rate-limit':
        return vscode.LanguageModelError.Blocked(`${where}: ${reason}.`);
      default:
        return new Error(`${where}: ${reason}.`);
    }
  }
}

function toMessage(m: vscode.LanguageModelChatRequestMessage): Message {
  const role =
    m.role === vscode.LanguageModelChatMessageRole.User ? 'user' : m.role === vscode.LanguageModelChatMessageRole.Assistant ? 'assistant' : 'system';
  return { role, parts: m.content.flatMap(toPart) };
}

function toPart(p: unknown): Part[] {
  if (p instanceof vscode.LanguageModelTextPart) return p.value ? [{ kind: 'text', text: p.value }] : [];
  if (p instanceof vscode.LanguageModelToolCallPart) return [{ kind: 'toolCall', id: p.callId, name: p.name, input: p.input }];
  if (p instanceof vscode.LanguageModelToolResultPart) return [{ kind: 'toolResult', callId: p.callId, text: p.content.map(contentText).join('\n') }];
  if (ThinkingPart && p instanceof ThinkingPart) {
    const value = (p as { value: string | string[] }).value;
    const text = Array.isArray(value) ? value.join('') : value;
    return text ? [{ kind: 'thinking', text }] : [];
  }
  if (p instanceof vscode.LanguageModelDataPart) {
    if (p.mimeType.startsWith('image/')) return [{ kind: 'image', mime: p.mimeType, data: p.data }];
    // Copilot Chat marks prompt-cache breakpoints with this mime type.
    if (p.mimeType === 'cache_control') return [{ kind: 'cacheBreakpoint' }];
    // Other data parts (stateful markers, context management) carry no model-visible content.
    return p.mimeType.startsWith('text/') || p.mimeType.includes('json') ? [{ kind: 'text', text: new TextDecoder().decode(p.data) }] : [];
  }
  return [];
}

function contentText(c: unknown): string {
  if (c instanceof vscode.LanguageModelTextPart) return c.value;
  if (c instanceof vscode.LanguageModelDataPart) return new TextDecoder().decode(c.data);
  return typeof c === 'string' ? c : JSON.stringify(c);
}

function estimateTokens(parts: Part[]): number {
  let chars = 0;
  for (const p of parts) {
    if (p.kind === 'text' || p.kind === 'thinking' || p.kind === 'toolResult') chars += p.text.length;
    else if (p.kind === 'toolCall') chars += p.name.length + JSON.stringify(p.input).length;
  }
  return Math.ceil(chars / 4);
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

function sleep(ms: number, token: vscode.CancellationToken): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    const sub = token.onCancellationRequested(done);
    function done() {
      clearTimeout(timer);
      sub.dispose();
      resolve();
    }
  });
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

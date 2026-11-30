import * as vscode from 'vscode';
import type { OpencodeClient, OpencodeModel } from './opencode.ts';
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

/** Exposes OpenCode's models in VS Code's model picker. */
export class OpencodeChatProvider implements vscode.LanguageModelChatProvider<ModelInfo> {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeLanguageModelChatInformation = this.changed.event;
  private readonly client: OpencodeClient;
  private readonly log: vscode.LogOutputChannel;

  constructor(client: OpencodeClient, log: vscode.LogOutputChannel) {
    this.client = client;
    this.log = log;
  }

  refresh(): void {
    this.changed.fire();
  }

  async provideLanguageModelChatInformation(): Promise<ModelInfo[]> {
    try {
      const { models, skipped } = await this.client.catalog();
      this.log.info(`OpenCode models: ${models.map((m) => m.key).join(', ') || 'none'}`);
      for (const s of skipped) this.log.info(`Skipped ${s.key}: ${s.reason}`);
      return models.map((model) => ({
        model,
        id: model.key,
        name: model.name,
        family: model.modelID,
        version: model.providerID,
        detail: `OpenCode · ${model.providerName}`,
        tooltip: `${model.key} via OpenCode (${model.baseURL})`,
        maxInputTokens: Math.max(1, model.context - model.output),
        maxOutputTokens: model.output,
        capabilities: { toolCalling: model.tools, imageInput: model.imageInput },
      }));
    } catch (err) {
      this.log.error(`Could not read models from OpenCode: ${message(err)}`);
      return [];
    }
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
      // Large output budgets slow some providers down or are rejected outright.
      maxOutputTokens: Math.min(model.output, 32_000),
    };

    const apiKey = await this.client.apiKey(model.providerID);
    const abort = new AbortController();
    const sub = token.onCancellationRequested(() => abort.abort());
    const started = Date.now();
    this.log.info(`→ ${model.key} (${req.messages.length} messages, ${req.tools.length} tools)`);
    try {
      const anthropic = model.wire === 'anthropic';
      const res = await fetch(`${model.baseURL}/${anthropic ? 'messages' : 'chat/completions'}`, {
        method: 'POST',
        signal: abort.signal,
        headers: {
          'content-type': 'application/json',
          ...(anthropic
            ? { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }
            : { authorization: `Bearer ${apiKey}` }),
        },
        body: JSON.stringify(anthropic ? anthropicBody(req) : openAIBody(req)),
      });
      if (!res.ok || !res.body) {
        throw new Error(`${model.key}: HTTP ${res.status} ${(await res.text()).slice(0, 500)}`);
      }
      const stream = anthropic ? new AnthropicStream() : new OpenAIStream();
      let usage: Extract<ResponseEvent, { type: 'usage' }> | undefined;
      for await (const data of sseData(res.body as unknown as AsyncIterable<Uint8Array>)) {
        for (const e of stream.push(data)) {
          if (e.type === 'usage') usage = e;
          else if (e.type === 'text') progress.report(new vscode.LanguageModelTextPart(e.text));
          else progress.report(new vscode.LanguageModelToolCallPart(e.id, e.name, e.input));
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
      this.log.info(
        `← ${model.key} in ${Date.now() - started}ms` +
          (usage ? ` (prompt ${usage.promptTokens}, completion ${usage.completionTokens}, cached ${usage.cachedTokens})` : ' (no usage reported)'),
      );
    } catch (err) {
      if (token.isCancellationRequested) return;
      this.log.error(message(err));
      throw err;
    } finally {
      sub.dispose();
    }
  }

  async provideTokenCount(_info: ModelInfo, text: string | vscode.LanguageModelChatRequestMessage): Promise<number> {
    const s = typeof text === 'string' ? text : toMessage(text).parts.map((p) => (p.kind === 'text' ? p.text : p.kind === 'toolResult' ? p.text : JSON.stringify(p))).join('');
    // Rough estimate: these providers expose no tokenizer, and VS Code only uses this for budgeting.
    return Math.ceil(s.length / 4);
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
  if (p instanceof vscode.LanguageModelDataPart) {
    if (p.mimeType.startsWith('image/')) return [{ kind: 'image', mime: p.mimeType, data: p.data }];
    // Non-image data parts (e.g. cache-control markers) carry no model-visible content.
    return p.mimeType.startsWith('text/') || p.mimeType.includes('json') ? [{ kind: 'text', text: new TextDecoder().decode(p.data) }] : [];
  }
  return [];
}

function contentText(c: unknown): string {
  if (c instanceof vscode.LanguageModelTextPart) return c.value;
  if (c instanceof vscode.LanguageModelDataPart) return new TextDecoder().decode(c.data);
  return typeof c === 'string' ? c : JSON.stringify(c);
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

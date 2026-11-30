// Runs inside the isolated VS Code's extension host (loaded by drive.mjs as the
// extensionTestsPath). Drives the OpenCode provider through the public vscode.lm
// API, the same path VS Code chat uses, and writes one JSON proof per journey.
const vscode = require('vscode');
const fs = require('node:fs');
const path = require('node:path');

const OUT = process.env.VERIFY_OUT;
const FEATURE = process.env.VERIFY_FEATURE;
const PINNED = process.env.VERIFY_MODEL || '';
const VENDOR = 'opencode';
// VS Code names the log folder after the extension id, which follows package.json.
const pkg = require(path.resolve(__dirname, '../../../../package.json'));
const EXTENSION_ID = `${pkg.publisher}.${pkg.name}`;

function save(name, data) {
  fs.writeFileSync(path.join(OUT, `${name}.json`), JSON.stringify(data, null, 2));
}

async function models() {
  // Models resolve asynchronously (the provider shells out to `opencode api`), so poll.
  const deadline = Date.now() + 90_000;
  let found = [];
  while (Date.now() < deadline) {
    found = await vscode.lm.selectChatModels({ vendor: VENDOR });
    if (found.length) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  return found;
}

async function collect(model, messages, options = {}) {
  const res = await model.sendRequest(messages, { justification: 'verify-opencode-models', ...options });
  const parts = [];
  for await (const p of res.stream) {
    if (p instanceof vscode.LanguageModelTextPart) parts.push({ kind: 'text', value: p.value });
    else if (p instanceof vscode.LanguageModelToolCallPart) parts.push({ kind: 'toolCall', callId: p.callId, name: p.name, input: p.input });
    else if (p instanceof vscode.LanguageModelDataPart) parts.push({ kind: 'data', mimeType: p.mimeType, json: tryJson(p.data) });
    else if (vscode.LanguageModelThinkingPart && p instanceof vscode.LanguageModelThinkingPart) parts.push({ kind: 'thinking', value: [].concat(p.value).join('') });
    else parts.push({ kind: 'other', type: p && p.constructor && p.constructor.name });
  }
  return parts;
}

function tryJson(bytes) {
  const s = new TextDecoder().decode(bytes);
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

const text = (parts) => parts.filter((p) => p.kind === 'text').map((p) => p.value).join('');

/**
 * Picks a model that actually answers: the pinned one, or the first in VS Code's list
 * whose provider accepts the request. Every attempt is recorded so a skipped provider
 * (no credit, bad key) shows up in the evidence instead of silently vanishing.
 */
async function workingModel(all) {
  const candidates = PINNED ? all.filter((m) => m.id === PINNED) : all;
  if (PINNED && !candidates.length) throw new Error(`--model ${PINNED} is not among the OpenCode models VS Code lists`);
  const attempts = [];
  for (const m of candidates) {
    try {
      const parts = await collect(m, [vscode.LanguageModelChatMessage.User('Reply with exactly the word PONG and nothing else.')]);
      attempts.push({ id: m.id, ok: true, text: text(parts) });
      return { model: m, parts, attempts };
    } catch (err) {
      attempts.push({ id: m.id, ok: false, error: String(err && err.message ? err.message : err).slice(0, 300) });
    }
  }
  save('model-attempts', attempts);
  throw new Error(`no OpenCode model answered; see model-attempts.json`);
}

const journeys = {
  async models() {
    const all = await models();
    const list = all.map((m) => ({ id: m.id, name: m.name, vendor: m.vendor, family: m.family, maxInputTokens: m.maxInputTokens }));
    save('models', { count: list.length, models: list });
    if (!list.length) throw new Error('VS Code lists no models for vendor "opencode"');
    if (new Set(list.map((m) => m.id)).size !== list.length) throw new Error('duplicate model ids');
    if (list.some((m) => m.vendor !== VENDOR || !(m.maxInputTokens > 0))) throw new Error('model with wrong vendor or no context size');
  },

  async chat() {
    const { model, parts, attempts } = await workingModel(await models());
    save('chat', { model: model.id, attempts, parts });
    if (!/PONG/i.test(text(parts))) throw new Error(`expected PONG, got ${JSON.stringify(text(parts))}`);
  },

  async tools() {
    const { model } = await workingModel(await models());
    const tool = {
      name: 'get_weather',
      description: 'Get the current weather for a city',
      inputSchema: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
    };
    const ask = vscode.LanguageModelChatMessage.User('What is the weather in Rome right now? Use the tool.');
    // Auto is what VS Code chat sends; Required makes some gateway models fill arguments
    // with schema placeholders (e.g. {"city":"string"}), which says nothing about the extension.
    const first = await collect(model, [ask], { tools: [tool], toolMode: vscode.LanguageModelChatToolMode.Auto });
    const call = first.find((p) => p.kind === 'toolCall');
    if (!call) throw new Error(`no tool call; got ${JSON.stringify(first).slice(0, 300)}`);
    const second = await collect(
      model,
      [
        ask,
        vscode.LanguageModelChatMessage.Assistant([new vscode.LanguageModelToolCallPart(call.callId, call.name, call.input)]),
        vscode.LanguageModelChatMessage.User([
          new vscode.LanguageModelToolResultPart(call.callId, [new vscode.LanguageModelTextPart('Sunny, 31 degrees Celsius')]),
        ]),
      ],
      { tools: [tool] },
    );
    save('tools', { model: model.id, toolCall: call, followUp: second });
    if (call.name !== 'get_weather' || !/rome/i.test(JSON.stringify(call.input))) throw new Error('tool call has wrong name or arguments');
    if (!/31/.test(text(second))) throw new Error(`follow-up ignores the tool result: ${JSON.stringify(text(second))}`);
  },

  async usage() {
    const { model, parts } = await workingModel(await models());
    const usage = parts.find((p) => p.kind === 'data' && p.mimeType === 'usage');
    save('usage', { model: model.id, usage: usage ? usage.json : null, parts });
    if (!usage) throw new Error('no "usage" data part; the context-window indicator cannot update');
    const u = usage.json;
    for (const k of ['prompt_tokens', 'completion_tokens', 'total_tokens']) {
      if (typeof u[k] !== 'number') throw new Error(`usage.${k} is not a number`);
    }
    if (!(u.prompt_tokens > 0) || u.total_tokens !== u.prompt_tokens + u.completion_tokens) throw new Error(`implausible usage ${JSON.stringify(u)}`);
  },

  async thinking() {
    const { model } = await workingModel(await models());
    const parts = await collect(model, [vscode.LanguageModelChatMessage.User('Think step by step, then answer with just the number: what is 17 * 23?')]);
    const thinking = parts.filter((p) => p.kind === 'thinking').map((p) => p.value).join('');
    save('thinking', { model: model.id, thinkingChars: thinking.length, thinking: thinking.slice(0, 500), text: text(parts) });
    if (!thinking) throw new Error(`${model.id} streamed no thinking parts (the model may not reason; pin a reasoning model with --model)`);
    if (!/391/.test(text(parts))) throw new Error(`expected 391 in the answer, got ${JSON.stringify(text(parts))}`);
  },

  async unsupported() {
    if (!PINNED) throw new Error('the unsupported journey needs --model <id of a model that cannot chat>');
    const before = await models();
    const target = before.find((m) => m.id === PINNED);
    if (!target) throw new Error(`${PINNED} is not listed (already hidden? run the refresh journey first)`);
    const started = Date.now();
    let error;
    try {
      await collect(target, [vscode.LanguageModelChatMessage.User('hello')]);
    } catch (err) {
      error = { name: err && err.name, code: err && err.code, message: String(err && err.message ? err.message : err) };
    }
    const failedInMs = Date.now() - started;
    const deadline = Date.now() + 15_000;
    let hidden = false;
    while (Date.now() < deadline && !hidden) {
      hidden = !(await vscode.lm.selectChatModels({ vendor: VENDOR })).some((m) => m.id === PINNED);
      if (!hidden) await new Promise((r) => setTimeout(r, 500));
    }
    await vscode.commands.executeCommand('opencodeModels.refresh');
    let restored = false;
    const until = Date.now() + 30_000;
    while (Date.now() < until && !restored) {
      restored = (await vscode.lm.selectChatModels({ vendor: VENDOR })).some((m) => m.id === PINNED);
      if (!restored) await new Promise((r) => setTimeout(r, 500));
    }
    save('unsupported', { model: PINNED, error, failedInMs, hiddenAfterFailure: hidden, restoredAfterRefresh: restored });
    if (!error) throw new Error(`${PINNED} answered; it is a chat model, so this journey proves nothing`);
    if (!/can't be used for chat/.test(error.message)) throw new Error(`error was not recognised as an unsupported model: ${error.message}`);
    if (failedInMs > 5000) throw new Error(`took ${failedInMs}ms; a permanent failure should not be retried`);
    if (!hidden) throw new Error('model still listed after the failure');
    if (!restored) throw new Error('Refresh Models did not bring the model back');
  },

  async refresh() {
    const logFile = () => {
      const root = path.join(process.env.VERIFY_USER_DATA, 'logs');
      for (const s of fs.readdirSync(root)) {
        for (const w of fs.readdirSync(path.join(root, s))) {
          const f = path.join(root, s, w, 'exthost', EXTENSION_ID, 'OpenCode Models.log');
          if (fs.existsSync(f)) return f;
        }
      }
      throw new Error('extension output channel log not found');
    };
    await models();
    const count = (f) => (fs.readFileSync(f, 'utf8').match(/OpenCode models:/g) || []).length;
    const before = count(logFile());
    await vscode.commands.executeCommand('opencodeModels.refresh');
    const deadline = Date.now() + 60_000;
    let after = before;
    while (Date.now() < deadline && after <= before) {
      await new Promise((r) => setTimeout(r, 1000));
      after = count(logFile());
    }
    const list = await vscode.lm.selectChatModels({ vendor: VENDOR });
    save('refresh', { catalogReadsBefore: before, catalogReadsAfter: after, modelsAfter: list.length });
    if (after <= before) throw new Error('Refresh Models did not make VS Code re-read the OpenCode catalog');
    if (!list.length) throw new Error('models disappeared after refresh');
  },
};

exports.run = async function run() {
  // `unsupported` needs a specific non-chat model, so `all` leaves it out.
  const names = FEATURE === 'all' ? Object.keys(journeys).filter((n) => n !== 'unsupported') : [FEATURE];
  const results = {};
  let failed = false;
  for (const name of names) {
    const started = Date.now();
    try {
      await journeys[name]();
      results[name] = { ok: true, ms: Date.now() - started };
    } catch (err) {
      failed = true;
      results[name] = { ok: false, ms: Date.now() - started, error: String(err && err.message ? err.message : err) };
    }
  }
  save('summary', results);
  console.log('[verify] ' + JSON.stringify(results));
  if (failed) throw new Error('verification failed: ' + JSON.stringify(results));
};

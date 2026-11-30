// Classifies provider failures so the extension can retry what may succeed, stop
// retrying what never will, and show the user the provider's own message instead
// of a raw JSON body. Pure: no `vscode` import.

export type FailureKind =
  /** The model exists but cannot serve chat requests (e.g. an embeddings or decisions model). */
  | 'unsupported-model'
  /** Missing, invalid or revoked API key. */
  | 'auth'
  /** Out of credit or quota; retrying will not help until the account changes. */
  | 'quota'
  /** Rate limited; worth retrying after a delay. */
  | 'rate-limit'
  /** Network error, timeout, overload or 5xx; worth retrying. */
  | 'transient'
  /** Any other rejected request. */
  | 'bad-request';

export interface ProviderFailure {
  kind: FailureKind;
  /** HTTP status, absent for network errors. */
  status?: number;
  /** Human-readable message, as close to the provider's own words as possible. */
  message: string;
  /** Server-suggested delay before retrying. */
  retryAfterMs?: number;
}

export class ProviderError extends Error {
  readonly failure: ProviderFailure;

  constructor(failure: ProviderFailure) {
    super(failure.message);
    this.failure = failure;
  }
}

const UNSUPPORTED_MODEL = [
  /cannot be used with the [\w/.-]*chat\/completions/i,
  /not a chat model/i,
  /does not support (the )?chat/i,
  /(model|endpoint) (is )?not supported (for|by|with) (chat|this endpoint)/i,
  /only supported (in|by|on) (the )?v1\/(responses|completions|embeddings)/i,
  /model[_ ]not[_ ]found|the model .* does not exist/i,
];
const QUOTA = [/credit balance/i, /insufficient[_ ]quota/i, /billing/i, /exceeded your current quota/i, /payment required/i];

export function classifyHttpFailure(status: number, body: string, headers?: { get(name: string): string | null }): ProviderFailure {
  const message = providerMessage(body) ?? `HTTP ${status}`;
  const retryAfterMs = parseRetryAfter(headers?.get('retry-after') ?? null);
  const base = { status, message, ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) };

  if (QUOTA.some((r) => r.test(message)) || status === 402) return { kind: 'quota', ...base };
  if ((status === 400 || status === 404 || status === 422) && UNSUPPORTED_MODEL.some((r) => r.test(message))) {
    return { kind: 'unsupported-model', ...base };
  }
  if (status === 401 || status === 403) return { kind: 'auth', ...base };
  if (status === 429) return { kind: 'rate-limit', ...base };
  // 529 is Anthropic's "overloaded".
  if (status === 408 || status === 409 || status === 529 || status >= 500) return { kind: 'transient', ...base };
  return { kind: 'bad-request', ...base };
}

/** A failure carried inside an otherwise successful stream (an SSE `error` payload). */
export function classifyStreamFailure(message: string): ProviderFailure {
  if (QUOTA.some((r) => r.test(message))) return { kind: 'quota', message };
  if (/overloaded|rate limit|try again/i.test(message)) return { kind: 'transient', message };
  return { kind: 'bad-request', message };
}

export function networkFailure(err: unknown): ProviderFailure {
  const cause = err instanceof Error && err.cause instanceof Error ? `: ${err.cause.message}` : '';
  return { kind: 'transient', message: `${err instanceof Error ? err.message : String(err)}${cause}` };
}

const MAX_ATTEMPTS = 3;
const MAX_DELAY_MS = 20_000;

/**
 * Delay before attempt `attempt + 1`, or `undefined` when the request should not be
 * retried. `attempt` counts from 0 for the first try.
 */
export function retryDelayMs(failure: ProviderFailure, attempt: number, random: () => number = Math.random): number | undefined {
  if (failure.kind !== 'rate-limit' && failure.kind !== 'transient') return undefined;
  if (attempt + 1 >= MAX_ATTEMPTS) return undefined;
  if (failure.retryAfterMs !== undefined) return failure.retryAfterMs <= MAX_DELAY_MS ? failure.retryAfterMs : undefined;
  const base = 1000 * 2 ** attempt;
  return Math.round(base / 2 + random() * (base / 2));
}

/**
 * Pulls the most specific message out of a provider error body. Gateways such as
 * LiteLLM nest the upstream error as JSON inside their own message, so the innermost
 * `"message"` is usually the one a person can act on.
 */
export function providerMessage(body: string): string | undefined {
  const text = body.trim();
  if (!text) return undefined;
  let outer: string | undefined;
  try {
    const json = JSON.parse(text) as { error?: { message?: unknown } | string; message?: unknown };
    const err = json.error;
    outer =
      typeof err === 'string' ? err : typeof err?.message === 'string' ? err.message : typeof json.message === 'string' ? json.message : undefined;
  } catch {
    return text.slice(0, 300);
  }
  if (!outer) return text.slice(0, 300);
  const nested = [...outer.matchAll(/"message"\s*:\s*"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1].replace(/\\"/g, '"'));
  return (nested.at(-1) ?? outer).trim().slice(0, 500);
}

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

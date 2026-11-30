import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyHttpFailure, providerMessage, retryDelayMs } from '../src/errors.ts';

const headers = (h: Record<string, string>) => ({ get: (n: string) => h[n.toLowerCase()] ?? null });

// Shape of a LiteLLM gateway error wrapping an upstream router's error (names made up).
const nested = JSON.stringify({
  error: {
    message:
      'litellm.BadRequestError: RouterException - {"error":{"message":"acme/router-v1 is a decisions model and cannot be used with the chat/completions endpoint. Use the /api/alpha/decisions endpoint instead.","code":400}}\n\nLiteLLM: model group team/decider failed with the error above.',
    type: 'invalid_request_error',
    code: '400',
  },
});

test('the innermost provider message is extracted from nested gateway errors', () => {
  assert.equal(
    providerMessage(nested),
    'acme/router-v1 is a decisions model and cannot be used with the chat/completions endpoint. Use the /api/alpha/decisions endpoint instead.',
  );
  assert.equal(providerMessage('{"type":"error","error":{"type":"invalid_request_error","message":"bad"}}'), 'bad');
  assert.equal(providerMessage('<html>gateway down</html>'), '<html>gateway down</html>');
  assert.equal(providerMessage(''), undefined);
});

test('failures are classified by status and message', () => {
  const kind = (status: number, body: string) => classifyHttpFailure(status, body).kind;
  assert.equal(kind(400, nested), 'unsupported-model');
  assert.equal(kind(404, '{"error":{"message":"The model `x` does not exist"}}'), 'unsupported-model');
  assert.equal(kind(400, '{"error":{"message":"Your credit balance is too low to access the API."}}'), 'quota');
  assert.equal(kind(402, ''), 'quota');
  assert.equal(kind(401, '{"error":{"message":"invalid x-api-key"}}'), 'auth');
  assert.equal(kind(429, ''), 'rate-limit');
  assert.equal(kind(529, '{"type":"error","error":{"message":"Overloaded"}}'), 'transient');
  assert.equal(kind(503, ''), 'transient');
  assert.equal(kind(400, '{"error":{"message":"messages: field required"}}'), 'bad-request');
});

test('only rate limits and transient failures are retried, at most three attempts', () => {
  const half = () => 0.5;
  assert.equal(retryDelayMs(classifyHttpFailure(400, nested), 0), undefined);
  assert.equal(retryDelayMs(classifyHttpFailure(401, ''), 0), undefined);
  assert.equal(retryDelayMs(classifyHttpFailure(400, '{"error":{"message":"credit balance is too low"}}'), 0), undefined);
  assert.equal(retryDelayMs(classifyHttpFailure(503, ''), 0, half), 750);
  assert.equal(retryDelayMs(classifyHttpFailure(503, ''), 1, half), 1500);
  assert.equal(retryDelayMs(classifyHttpFailure(503, ''), 2, half), undefined);
});

test('Retry-After is honoured when reasonable and gives up when too long', () => {
  assert.equal(retryDelayMs(classifyHttpFailure(429, '', headers({ 'retry-after': '3' })), 0), 3000);
  assert.equal(retryDelayMs(classifyHttpFailure(429, '', headers({ 'retry-after': '600' })), 0), undefined);
});

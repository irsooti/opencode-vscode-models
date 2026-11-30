import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { OpencodeClient } from '../src/opencode.ts';

/** A stand-in `opencode` executable that answers `api GET <path>` and logs each call. */
function fakeOpencode(): { bin: string; calls: () => number } {
  const dir = mkdtempSync(join(tmpdir(), 'fake-opencode-'));
  const log = join(dir, 'calls.log');
  const bin = join(dir, 'opencode');
  writeFileSync(
    bin,
    `#!/usr/bin/env node
const fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(log)}, process.argv[4] + '\\n');
const data = {
  '/api/model': [{ id: 'm', providerID: 'p', package: '@ai-sdk/openai-compatible', settings: { baseURL: 'https://x/v1' } }],
  '/api/provider': [{ id: 'p', name: 'P' }],
  '/api/credential': [{ integrationID: 'p', active: true, value: { type: 'key', key: 'k' } }],
}[process.argv[4]];
process.stdout.write(JSON.stringify({ data }));
`,
  );
  chmodSync(bin, 0o755);
  writeFileSync(log, '');
  return { bin, calls: () => readFileSync(log, 'utf8').split('\n').filter(Boolean).length };
}

test('catalog and key reads are cached until invalidated', async () => {
  const fake = fakeOpencode();
  const client = new OpencodeClient(() => fake.bin);
  const [a, b] = await Promise.all([client.catalog(), client.catalog()]);
  assert.deepEqual(a.models.map((m) => m.key), ['p/m']);
  assert.equal(b, b);
  assert.equal(await client.apiKey('p'), 'k');
  assert.equal(fake.calls(), 3, 'concurrent and repeated reads share one call per API path');
  client.invalidate();
  await client.catalog();
  assert.equal(fake.calls(), 6);
});

test('a failed read is not cached', async () => {
  const fake = fakeOpencode();
  let bin = '/nonexistent/opencode';
  const client = new OpencodeClient(() => bin);
  await assert.rejects(client.catalog());
  bin = fake.bin;
  assert.equal((await client.catalog()).models.length, 1);
});

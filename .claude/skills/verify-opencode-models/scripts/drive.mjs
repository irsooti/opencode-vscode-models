#!/usr/bin/env node
// Launches an isolated instance of the installed VS Code with this repo's extension,
// runs one feature journey inside its extension host (driver.cjs), and copies the
// evidence to .verify-artifacts/<run-id>/.
//
// Usage: node .claude/skills/verify-opencode-models/scripts/drive.mjs <feature> [--model <id>] [--run-id <id>]
//   feature: models | chat | tools | usage | thinking | refresh | unsupported | all
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runTests } from '@vscode/test-electron';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../../../..');
const args = process.argv.slice(2);
const feature = args[0];
const FEATURES = ['models', 'chat', 'tools', 'usage', 'thinking', 'refresh', 'unsupported', 'all'];
if (!FEATURES.includes(feature)) {
  console.error(`usage: drive.mjs <${FEATURES.join('|')}> [--model <id>] [--run-id <id>]`);
  process.exit(2);
}
const flag = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};

const runId = flag('--run-id') ?? `${new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')}-${feature}`;
// Short on purpose: VS Code puts an IPC socket in the user-data dir and macOS caps
// socket paths at 103 chars, which $TMPDIR (/var/folders/...) already nearly uses up.
const scratchRoot = process.env.VERIFY_SCRATCH ?? '/tmp/vom';
const scratch = join(scratchRoot, runId);
const userData = join(scratch, 'user-data');
const extensionsDir = join(scratch, 'extensions');
const evidence = join(repo, '.verify-artifacts', runId);
for (const d of [userData, extensionsDir, evidence]) mkdirSync(d, { recursive: true });

const vscodeExecutablePath = process.env.VSCODE_BIN ?? '/Applications/Visual Studio Code.app/Contents/MacOS/Code';
if (!existsSync(join(repo, 'dist/extension.js'))) {
  console.error('dist/extension.js missing: run `npm run build` first');
  process.exit(2);
}

console.log(`run-id:   ${runId}`);
console.log(`scratch:  ${scratch}`);
console.log(`evidence: ${evidence}`);

let exitCode = 0;
try {
  exitCode = await runTests({
    vscodeExecutablePath,
    extensionDevelopmentPath: repo,
    extensionTestsPath: join(here, 'driver.cjs'),
    launchArgs: [
      repo,
      `--user-data-dir=${userData}`,
      `--extensions-dir=${extensionsDir}`,
      '--skip-welcome',
      '--skip-release-notes',
      '--disable-workspace-trust',
      '--disable-telemetry',
    ],
    extensionTestsEnv: {
      VERIFY_FEATURE: feature,
      VERIFY_OUT: evidence,
      VERIFY_MODEL: flag('--model') ?? process.env.VERIFY_MODEL ?? '',
      VERIFY_USER_DATA: userData,
    },
  });
} catch (err) {
  console.error(`launch failed: ${err instanceof Error ? err.message : err}`);
  exitCode = 1;
}

// The extension's output channel is part of the proof: it records what OpenCode
// resolved and the token usage of every request.
const logsRoot = join(userData, 'logs');
const pkg = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
const extensionId = `${pkg.publisher}.${pkg.name}`;
if (existsSync(logsRoot)) {
  for (const session of readdirSync(logsRoot)) {
    for (const win of readdirSync(join(logsRoot, session)).filter((w) => w.startsWith('window'))) {
      const log = join(logsRoot, session, win, 'exthost', extensionId);
      if (existsSync(log)) cpSync(log, join(evidence, `${win}-output-channel`), { recursive: true });
    }
  }
}
writeFileSync(join(evidence, 'run.json'), JSON.stringify({ runId, feature, exitCode, vscodeExecutablePath, scratch }, null, 2));
console.log(exitCode === 0 ? `PASS ${feature}` : `FAIL ${feature} (exit ${exitCode})`);
process.exit(exitCode);

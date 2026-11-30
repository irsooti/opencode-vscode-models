import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import * as vscode from 'vscode';
import { OpencodeClient } from './opencode.ts';
import { OpencodeChatProvider } from './provider.ts';

export function activate(context: vscode.ExtensionContext): void {
  const log = vscode.window.createOutputChannel('OpenCode Models', { log: true });
  const client = new OpencodeClient(() => resolveBin(vscode.workspace.getConfiguration('opencodeModels').get<string>('opencodePath', '')));
  const provider = new OpencodeChatProvider(client, log, {
    get: () => context.globalState.get<Record<string, string>>(UNUSABLE_KEY, {}),
    set: (value) => context.globalState.update(UNUSABLE_KEY, value),
  });

  context.subscriptions.push(
    log,
    vscode.lm.registerLanguageModelChatProvider('opencode', provider),
    vscode.commands.registerCommand('opencodeModels.refresh', async () => {
      await provider.refresh();
      log.show(true);
    }),
    vscode.commands.registerCommand('opencodeModels.status', () => showStatus(provider, client, log)),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('opencodeModels')) void provider.refresh();
    }),
  );
  // VS Code resolves a provider's models only on a change event or a vendor-less
  // selectChatModels call; announce ours so they reach the picker right away.
  provider.announce();
}

const UNUSABLE_KEY = 'opencodeModels.unusableModels';

/** Writes a setup report to the output channel and summarises it in a notification. */
async function showStatus(provider: OpencodeChatProvider, client: OpencodeClient, log: vscode.LogOutputChannel): Promise<void> {
  const bin = client.binary();
  const { catalog, error, unusable } = await provider.status();
  const lines = [`OpenCode executable: ${bin}`];
  if (error || !catalog) {
    lines.push(`Could not read OpenCode: ${error}`);
  } else {
    const byProvider = new Map<string, number>();
    for (const m of catalog.models) byProvider.set(m.providerName, (byProvider.get(m.providerName) ?? 0) + 1);
    const hidden = Object.keys(unusable).length;
    lines.push(
      `Serving ${catalog.models.length - hidden} model(s): ${[...byProvider].map(([p, n]) => `${p} ${n}`).join(', ') || 'none'}`,
      ...Object.entries(unusable).map(([key, reason]) => `Hidden ${key}: ${reason}`),
      ...catalog.skipped.map((s) => `Skipped ${s.key}: ${s.reason}`),
    );
  }
  for (const l of lines) log.info(`[status] ${l}`);
  log.show(true);
  const summary = error ? `OpenCode not reachable: ${error}` : lines[1];
  const pick = await vscode.window.showInformationMessage(summary, 'Refresh Models');
  if (pick) await provider.refresh();
}

/**
 * VS Code started from the Dock may not have the shell's PATH, so fall back to the
 * usual install locations before giving up.
 */
function resolveBin(configured: string): string {
  if (configured) return configured;
  const dirs = [
    ...(process.env.PATH ?? '').split(delimiter),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    join(homedir(), '.opencode', 'bin'),
    join(homedir(), '.local', 'bin'),
  ];
  for (const dir of dirs) {
    const candidate = join(dir, process.platform === 'win32' ? 'opencode.exe' : 'opencode');
    if (dir && existsSync(candidate)) return candidate;
  }
  return 'opencode';
}

export function deactivate(): void {}

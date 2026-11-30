import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import * as vscode from 'vscode';
import { OpencodeClient } from './opencode.ts';
import { OpencodeChatProvider } from './provider.ts';

export function activate(context: vscode.ExtensionContext): void {
  const log = vscode.window.createOutputChannel('OpenCode Models', { log: true });
  const client = new OpencodeClient(() => resolveBin(vscode.workspace.getConfiguration('opencodeModels').get<string>('opencodePath', '')));
  const provider = new OpencodeChatProvider(client, log);

  context.subscriptions.push(
    log,
    vscode.lm.registerLanguageModelChatProvider('opencode', provider),
    vscode.commands.registerCommand('opencodeModels.refresh', () => {
      provider.refresh();
      log.show(true);
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('opencodeModels')) provider.refresh();
    }),
  );
  // VS Code resolves a provider's models only on a change event or a vendor-less
  // selectChatModels call; announce ours so they reach the picker right away.
  provider.refresh();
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

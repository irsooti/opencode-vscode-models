// Reads models, provider endpoints and credentials from OpenCode's server via
// `opencode api`, so whatever OpenCode resolves (config, plugins such as the AI
// gateway, stored keys) is exactly what VS Code gets.

import { execFile } from 'node:child_process';

export type Wire = 'openai' | 'anthropic';

export interface OpencodeModel {
  /** `<providerID>/<modelID>`, unique across providers. */
  key: string;
  providerID: string;
  providerName: string;
  modelID: string;
  name: string;
  wire: Wire;
  baseURL: string;
  tools: boolean;
  imageInput: boolean;
  context: number;
  output: number;
}

interface ApiModel {
  id: string;
  modelID?: string;
  providerID: string;
  name?: string;
  package?: string;
  settings?: { baseURL?: string };
  capabilities?: { tools?: boolean; input?: string[] };
  status?: string;
  enabled?: boolean;
  limit?: { context?: number; output?: number };
}

interface ApiProvider {
  id: string;
  integrationID?: string;
  name?: string;
  package?: string;
  settings?: { baseURL?: string };
}

interface ApiCredential {
  integrationID: string;
  active?: boolean;
  value?: { type?: string; key?: string };
}

const DEFAULT_BASE_URL: Record<Wire, string> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
};

export function wireOf(pkg: string | undefined): Wire | undefined {
  if (!pkg) return undefined;
  if (/providers\/anthropic$|@ai-sdk\/anthropic$/.test(pkg)) return 'anthropic';
  if (/providers\/(openai-compatible|openai)$|@ai-sdk\/(openai-compatible|openai)$/.test(pkg)) return 'openai';
  return undefined;
}

export interface Catalog {
  models: OpencodeModel[];
  /** Models OpenCode knows but this extension can't serve, with the reason. */
  skipped: Array<{ key: string; reason: string }>;
}

/** Joins OpenCode's models, providers and credentials into the models VS Code can serve. */
export function buildCatalog(models: ApiModel[], providers: ApiProvider[], credentials: ApiCredential[]): Catalog {
  const providerById = new Map(providers.map((p) => [p.id, p]));
  const keyed = new Set(credentials.filter((c) => c.active !== false && c.value?.key).map((c) => c.integrationID));
  const out: Catalog = { models: [], skipped: [] };
  const seen = new Set<string>();
  for (const m of models) {
    const key = `${m.providerID}/${m.modelID ?? m.id}`;
    // OpenCode can list one model under several entries; VS Code needs unique ids.
    if (seen.has(key) || m.enabled === false || (m.status && m.status !== 'active')) continue;
    seen.add(key);
    const provider = providerById.get(m.providerID);
    const wire = wireOf(m.package ?? provider?.package);
    if (!wire) {
      out.skipped.push({ key, reason: `unsupported provider package ${m.package ?? provider?.package}` });
      continue;
    }
    if (!keyed.has(provider?.integrationID ?? m.providerID) && !keyed.has(m.providerID)) {
      out.skipped.push({ key, reason: 'no API key stored in OpenCode' });
      continue;
    }
    out.models.push({
      key,
      providerID: m.providerID,
      providerName: provider?.name ?? m.providerID,
      modelID: m.modelID ?? m.id,
      name: m.name ?? m.id,
      wire,
      baseURL: (m.settings?.baseURL ?? provider?.settings?.baseURL ?? DEFAULT_BASE_URL[wire]).replace(/\/+$/, ''),
      tools: m.capabilities?.tools ?? true,
      imageInput: m.capabilities?.input?.includes('image') ?? false,
      context: m.limit?.context ?? 128_000,
      output: m.limit?.output ?? 8_192,
    });
  }
  return out;
}

export class OpencodeClient {
  private readonly bin: () => string;

  constructor(bin: () => string) {
    this.bin = bin;
  }

  async catalog(): Promise<Catalog> {
    const [models, providers, credentials] = await Promise.all([
      this.get<{ data: ApiModel[] }>('/api/model'),
      this.get<{ data: ApiProvider[] }>('/api/provider'),
      this.get<{ data: ApiCredential[] }>('/api/credential'),
    ]);
    return buildCatalog(models.data, providers.data, credentials.data);
  }

  /** The active API key OpenCode holds for a provider. Read per request so key rotation in OpenCode just works. */
  async apiKey(providerID: string): Promise<string> {
    const [providers, credentials] = await Promise.all([
      this.get<{ data: ApiProvider[] }>('/api/provider'),
      this.get<{ data: ApiCredential[] }>('/api/credential'),
    ]);
    const integration = providers.data.find((p) => p.id === providerID)?.integrationID ?? providerID;
    const cred = credentials.data.find((c) => c.active !== false && (c.integrationID === integration || c.integrationID === providerID) && c.value?.key);
    if (!cred?.value?.key) throw new Error(`OpenCode has no API key for provider "${providerID}". Run \`opencode auth\` to add one.`);
    return cred.value.key.trim();
  }

  private get<T>(path: string): Promise<T> {
    return new Promise((resolve, reject) => {
      execFile(this.bin(), ['api', 'GET', path], { timeout: 30_000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
        if (err) {
          reject(new Error(`\`opencode api GET ${path}\` failed: ${stderr.trim() || err.message}`));
          return;
        }
        try {
          resolve(JSON.parse(stdout) as T);
        } catch {
          reject(new Error(`\`opencode api GET ${path}\` returned non-JSON: ${stdout.slice(0, 200)}`));
        }
      });
    });
  }
}

# OpenCode Models

Mostra nel selettore modelli della chat di VS Code i modelli configurati in [OpenCode](https://opencode.ai): provider, plugin (ad esempio un gateway LiteLLM aziendale) e chiavi salvate.

## Come funziona

```
VS Code chat ──vscode.lm──▶ estensione ──opencode api──▶ OpenCode (modelli, provider, chiavi)
                                 │
                                 └──HTTPS (streaming, tool)──▶ endpoint del provider
```

- L'elenco dei modelli arriva da `opencode api GET /api/model`, quindi da tutto ciò che OpenCode risolve: config, plugin e provider dinamici.
- Endpoint e chiave arrivano da `/api/provider` e `/api/credential`. La chiave viene riletta a ogni richiesta, quindi se la ruoti in OpenCode vale subito.
- La richiesta parte dall'estensione direttamente verso il provider, perché l'API di OpenCode per generare testo non supporta tool né streaming. I formati supportati sono OpenAI Chat Completions (`openai-compatible`, `openai`) e Anthropic Messages.
- Sono supportati streaming, tool calling (quindi agent mode) e immagini per i modelli che le accettano.

I modelli senza chiave salvata in OpenCode, o con un provider non supportato (es. Bedrock, Google), vengono saltati. Il motivo è scritto nel canale di output **OpenCode Models**.

## Uso

1. Installa il `.vsix` **nel profilo che usi**:
   `code --install-extension opencode-models-<versione>.vsix --profile "<nome profilo>"`.
2. Ricarica la finestra.
3. Nella chat, apri il selettore modelli: i modelli compaiono nel gruppo **OpenCode**. Se la sessione è **Copilot CLI**, passa a **Local**, perché le sessioni Copilot CLI mostrano solo i propri modelli.
4. Se aggiungi modelli o chiavi in OpenCode, esegui **OpenCode: Refresh Models**.

## Impostazioni

| Impostazione | Default | |
|---|---|---|
| `opencodeModels.opencodePath` | `""` | Eseguibile di OpenCode. Se vuoto, viene cercato nel PATH, in `/opt/homebrew/bin`, `/usr/local/bin` e `~/.opencode/bin` |

## Limiti

- Il conteggio dei token è una stima (caratteri/4): i provider non espongono un tokenizer.
- Le parti di ragionamento ("thinking") non vengono mostrate.
- L'output massimo per richiesta è limitato a 32k token.

## Sviluppo

```sh
npm install
npm test          # mapping dei formati, parsing dello stream, catalogo
npm run build
npm run package   # crea il .vsix
```

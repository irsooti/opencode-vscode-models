#!/usr/bin/env bash
# Read-only: is this machine worth driving? Exits non-zero on the first blocker.
set -uo pipefail

REPO="$(cd "$(dirname "$0")/../../../.." && pwd)"
CODE_BIN="${VSCODE_BIN:-/Applications/Visual Studio Code.app/Contents/MacOS/Code}"
OPENCODE_BIN="${OPENCODE_BIN:-$(command -v opencode || echo /opt/homebrew/bin/opencode)}"
fail() { echo "FAIL: $*"; exit 1; }

[ -x "$CODE_BIN" ] || fail "VS Code binary not found at $CODE_BIN (set VSCODE_BIN)"
APP_PKG="$(dirname "$CODE_BIN")/../Resources/app/package.json"
have=$(node -p "require('$APP_PKG').version" 2>/dev/null) || fail "cannot read VS Code version from $APP_PKG"
echo "vscode:   $have ($CODE_BIN)"

need=$(node -p "require('$REPO/package.json').engines.vscode.replace(/[^0-9.]/g,'')")
echo "engine:   requires >= $need"
node -e "const [a,b]=['$have','$need'].map(v=>v.split('.').map(Number));process.exit(a[0]*1e6+a[1]*1e3+a[2]>=b[0]*1e6+b[1]*1e3+b[2]?0:1)" || fail "VS Code $have is older than the extension's engine $need"

[ -x "$OPENCODE_BIN" ] || fail "opencode not found (set OPENCODE_BIN)"
echo "opencode: $("$OPENCODE_BIN" --version 2>/dev/null) ($OPENCODE_BIN)"

models=$("$OPENCODE_BIN" api GET /api/model 2>/dev/null) || fail "opencode server unreachable: \`opencode api GET /api/model\` failed"
echo "$models" | node -e '
  let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
    const m=JSON.parse(s).data;
    const by={};for(const x of m){by[x.providerID]=(by[x.providerID]||0)+1}
    console.log("models:   "+m.length+" in OpenCode "+JSON.stringify(by));
  })' || fail "unexpected /api/model payload"

"$OPENCODE_BIN" api GET /api/credential 2>/dev/null | node -e '
  let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
    const c=JSON.parse(s).data.filter(x=>x.active!==false&&x.value&&x.value.key);
    console.log("keys:     "+c.length+" active key credential(s) for: "+[...new Set(c.map(x=>x.integrationID))].filter(i=>!i.startsWith("mcp_")).join(", "));
    if(!c.length)process.exit(1);
  })' || fail "OpenCode holds no API key credential; models would all be skipped"

if [ -f "$REPO/dist/extension.js" ] && [ "$REPO/dist/extension.js" -nt "$REPO/src/provider.ts" ]; then
  echo "build:    dist/extension.js is newer than src"
else
  echo "build:    STALE or missing; run \`npm run build\` before driving"
fi

live=$(pgrep -f -- "--user-data-dir=${VERIFY_SCRATCH:-/tmp/vom}/" | wc -l | tr -d ' ')
echo "runs:     $live verification instance process(es) alive"
echo "OK"

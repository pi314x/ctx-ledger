// Runs the four layers together, as a host would: mcp-gate, lean-context, skills-router and agent-orchestrator are started
// over stdio from the checkouts next to this repository, each with the same CTX_LEDGER_FILE, CTX_LEDGER_SESSION and
// CTX_LEDGER_TASK in its environment. One task is driven through all of them, then the report is printed.
//
//   node examples/stack-demo.ts
//
// What it needs: the four repositories side by side, `npm ci` (pnpm install for agent-orchestrator) done in each,
// and lean-context built (`npm run build`). No model and no network: the orchestrator runs its mock runner, which
// echoes the instruction, so the ledger shows sizes and the cross-layer wiring, not real savings on real work.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { formatReport, readLedger, summarize } from '../src/index.ts';

const root = resolve(import.meta.dirname, '..', '..');
const repo = (name: string): string => resolve(root, name);

// The MCP client is not a dependency of this package; borrow the one mcp-gate has installed.
async function loadClient(): Promise<{ Client: new (info: { name: string; version: string }) => any; StdioClientTransport: new (params: object) => any }> {
  const base = resolve(repo('mcp-gate'), 'node_modules', '@modelcontextprotocol', 'client');
  type Condition = string | { [key: string]: Condition };
  const manifest = JSON.parse(readFileSync(join(base, 'package.json'), 'utf8')) as { exports: Record<string, Condition> };
  const file = (value: Condition | undefined): string | undefined => {
    if (typeof value === 'string') return value;
    if (value === undefined) return undefined;
    return file(value.import) ?? file(value.default);
  };
  const entry = (key: string): string => {
    const found = file(manifest.exports[key]);
    if (found === undefined) throw new Error(`@modelcontextprotocol/client has no ${key} export`);
    return pathToFileURL(resolve(base, found)).href;
  };
  const main = (await import(entry('.'))) as { Client: never };
  const stdio = (await import(entry('./stdio'))) as { StdioClientTransport: never };
  return { Client: main.Client, StdioClientTransport: stdio.StdioClientTransport };
}

const work = mkdtempSync(join(tmpdir(), 'ctx-ledger-stack-'));
const ledger = join(work, 'ledger.jsonl');
const shared = { CTX_LEDGER_FILE: ledger, CTX_LEDGER_SESSION: 'stack-demo', CTX_LEDGER_TASK: 'task-1' };
const task = 'find where the API rate limiting happens and have an agent summarize it';

const { Client, StdioClientTransport } = await loadClient();
const clients: { close(): Promise<void> }[] = [];

async function connect(name: string, command: string, args: string[], cwd: string, env: Record<string, string> = {}): Promise<any> {
  const client = new Client({ name: `stack-demo-${name}`, version: '0.0.0' });
  await client.connect(new StdioClientTransport({ command, args, cwd, env: { ...shared, ...env }, stderr: 'pipe' }));
  clients.push(client);
  return client;
}
const text = (result: { content?: { text?: string }[] }): string => (result.content ?? []).map((part) => part.text ?? '').join('');

try {
  const node = process.execPath;

  const skills = await connect('skills', node, ['--import', 'tsx', 'src/server.ts', '--transport', 'stdio'], resolve(repo('skills-router'), 'ts-mcp-server'));
  await skills.callTool({ name: 'list_skills', arguments: {} });
  const routed = (await skills.callTool({ name: 'route_skill', arguments: { task } })).structuredContent as { matches: { name: string }[] };
  await skills.callTool({ name: 'get_skill', arguments: { name: routed.matches[0]?.name ?? 'triage-alert' } });

  const gateConfig = join(work, 'gate.json');
  const { writeFileSync } = await import('node:fs');
  writeFileSync(gateConfig, JSON.stringify({ servers: { text: { command: node, args: ['--import', 'tsx', join(repo('mcp-gate'), 'tests/fixtures/downstream.ts')] } } }));
  const gate = await connect('gate', node, ['--import', 'tsx', 'src/index.ts', '--config', gateConfig], repo('mcp-gate'));
  await gate.listTools();
  await gate.callTool({ name: 'gate_route', arguments: { task: 'turn some text into capital letters' } });
  await gate.listTools();

  const context = await connect(
    'context',
    node,
    ['dist/index.js', '--root', join(repo('lean-context'), 'bench', 'fixtures', 'repo'), '--cache-dir', join(work, 'cache'), '--no-watch'],
    repo('lean-context')
  );
  await context.callTool({ name: 'ctx_search', arguments: { query: 'token bucket rate limiting' } });
  await context.callTool({ name: 'ctx_outline', arguments: { path: 'services/api/src/http/middleware.ts' } });

  const orchestrator = await connect('orchestrator', node, ['--import', 'tsx', 'src/index.ts'], repo('agent-orchestrator'), {
    ORCH_TRANSPORT: 'stdio',
    ORCH_DATA_DIR: join(work, 'orchestrator'),
    ORCH_DEFAULT_RUNNER: 'mock',
    ORCH_TOOL_PROFILE: 'core',
    ORCH_LOG_LEVEL: 'silent'
  });
  const delegated = await orchestrator.callTool({ name: 'delegate', arguments: { instruction: task, template: 'summarizer' } });
  if (delegated.isError === true) throw new Error(`delegate failed: ${text(delegated)}`);
} finally {
  for (const client of clients) await client.close().catch(() => undefined);
}

const { events, problems } = readLedger(ledger);
console.log(`${events.length} events from ${new Set(events.map((e) => e.layer)).size} layers, ${problems.length} skipped lines\n`);
console.log(formatReport(summarize(events)));
rmSync(work, { recursive: true, force: true });

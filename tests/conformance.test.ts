import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { ledgerFromEnv } from '../canonical/ledger.ts';
import { LEDGER_COUNTER, countTokens } from '../canonical/ledger-tokens.ts';
import { readLedger } from '../src/index.ts';

const dir = mkdtempSync(join(tmpdir(), 'ctx-ledger-conformance-'));
after(() => rmSync(dir, { recursive: true, force: true }));

const siblings = resolve(import.meta.dirname, '..', '..');
// A checkout may turn LF into CRLF (git autocrlf on Windows) in one repository and not in another: that is not drift.
const lf = (text: string): string => text.replace(/\r\n/g, '\n');
const canonical = (name: string): string => lf(readFileSync(resolve(import.meta.dirname, '..', 'canonical', name), 'utf8'));

describe('canonical writer', () => {
  const file = (name: string): string => join(dir, name);

  it('is off, and costs nothing, when CTX_LEDGER_FILE is not set', () => {
    assert.equal(ledgerFromEnv('gate', 'heuristic-v1', {}), undefined);
    assert.equal(ledgerFromEnv('gate', 'heuristic-v1', { CTX_LEDGER_FILE: '' }), undefined);
  });

  it('writes lines the real validator accepts, including with the optional fields', () => {
    const path = file('ok.jsonl');
    const recorder = ledgerFromEnv('gate', 'heuristic-v1', { CTX_LEDGER_FILE: path, CTX_LEDGER_SESSION: 'host-1', CTX_LEDGER_TASK: 'task-9' })!;
    recorder.record({ kind: 'route', sent: 120.4, baseline: 900 });
    recorder.record({ kind: 'delegate', sent: 50, task: 'explicit-task', meta: { outcome: 'empty', enabled: 3, hit: true } });
    const { events, problems } = readLedger(path);
    assert.deepEqual(problems, []);
    assert.equal(events.length, 2);
    assert.equal(events[0]!.sent, 120);
    assert.equal(events[0]!.session, 'host-1');
    assert.equal(events[0]!.task, 'task-9');
    assert.equal(events[1]!.task, 'explicit-task');
    assert.equal(recorder.dropped, 0);
  });

  it('replaces a session or task id that is not a valid id instead of writing a line readers would reject', () => {
    const path = file('badenv.jsonl');
    const recorder = ledgerFromEnv('gate', 'heuristic-v1', { CTX_LEDGER_FILE: path, CTX_LEDGER_SESSION: 'C:\\Users\\someone', CTX_LEDGER_TASK: 'fix the login bug' })!;
    recorder.record({ kind: 'route', sent: 1 });
    const { events, problems } = readLedger(path);
    assert.deepEqual(problems, []);
    assert.match(events[0]!.session, /^p-[0-9a-f]{8}$/);
    assert.equal(events[0]!.task, undefined);
  });

  it('drops what it cannot write validly, counts it, and never throws', () => {
    const path = file('drops.jsonl');
    const recorder = ledgerFromEnv('gate', 'heuristic-v1', { CTX_LEDGER_FILE: path })!;
    recorder.record({ kind: 'has spaces', sent: 1 });
    recorder.record({ kind: 'route', sent: -5 });
    recorder.record({ kind: 'route', sent: Number.NaN });
    recorder.record({ kind: 'route', sent: 1, baseline: Number.POSITIVE_INFINITY });
    assert.equal(recorder.dropped, 4);
    assert.equal(readLedger(path).events.length, 0);
  });

  it('keeps hostile meta from reaching the file: long strings are cut, objects and bad keys are left out', () => {
    const path = file('meta.jsonl');
    const recorder = ledgerFromEnv('gate', 'heuristic-v1', { CTX_LEDGER_FILE: path })!;
    const meta = {
      ok: 'x'.repeat(500),
      'bad key': 1,
      nested: { secret: 'task text' } as unknown as string,
      n: 3,
      ...Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`k${i}`, i]))
    };
    recorder.record({ kind: 'route', sent: 1, meta });
    const { events, problems } = readLedger(path);
    assert.deepEqual(problems, []);
    const written = events[0]!.meta!;
    assert.equal((written.ok as string).length, 128);
    assert.equal('bad key' in written, false);
    assert.equal('nested' in written, false);
    assert.ok(Object.keys(written).length <= 12);
  });

  it('drops a line over the size cap that the validator would accept per field', () => {
    const path = file('big.jsonl');
    const recorder = ledgerFromEnv('gate', 'heuristic-v1', { CTX_LEDGER_FILE: path })!;
    const meta = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`k${i}`, '€'.repeat(128)]));
    recorder.record({ kind: 'route', sent: 1, meta });
    assert.equal(recorder.dropped, 1);
    assert.equal(readLedger(path).events.length, 0);
  });

  it('never throws when the file cannot be written', () => {
    const blocker = file('a-file');
    writeFileSync(blocker, '');
    const recorder = ledgerFromEnv('gate', 'heuristic-v1', { CTX_LEDGER_FILE: join(blocker, 'x.jsonl') })!;
    recorder.record({ kind: 'route', sent: 1 });
    assert.equal(recorder.dropped, 1);
  });
});

describe('canonical token counter', () => {
  const samples = [
    '',
    'hello world',
    'export function verifyToken(token: string): Claims | undefined {\n  return decode(token);\n}\n',
    'FAIL  tests/units.test.ts > configuration > fills in defaults\nAssertionError: expected 42 to equal 43',
    '    indented\t\tand   spaced   text 12345678 and ünïcödé ✓ symbols !@#$%^&*()',
    'readFileSync createHTTPServer XMLHttpRequest snake_case_name',
    'astral characters 😀🚀 and CJK 日本語 and a lone \ud83d surrogate'
  ];

  it('is named heuristic-v1', () => {
    assert.equal(LEDGER_COUNTER, 'heuristic-v1');
  });

  const leanContext = resolve(siblings, 'lean-context', 'src', 'tokens.ts');
  it('counts exactly what lean-context heuristic-v1 counts', { skip: !existsSync(leanContext) && 'lean-context is not checked out next to ctx-ledger' }, async () => {
    const { defaultCounter } = (await import(pathToFileURL(leanContext).href)) as { defaultCounter: { method: string; count(text: string): number } };
    assert.equal(defaultCounter.method, LEDGER_COUNTER);
    for (const sample of samples) assert.equal(countTokens(sample), defaultCounter.count(sample), JSON.stringify(sample.slice(0, 30)));
  });
});

describe('the Python port in skills-router', () => {
  const pyDir = resolve(siblings, 'skills-router', 'python-mcp-server');
  const python = spawnSync('python', ['--version'], { encoding: 'utf8' });
  const skip = (!existsSync(pyDir) && 'skills-router is not checked out next to ctx-ledger') || (python.status !== 0 && 'python is not available');
  const run = (script: string, input: string, env: Record<string, string> = {}): string => {
    const result = spawnSync('python', ['-c', script], { cwd: pyDir, input, encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1', ...env } });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };

  const samples = [
    '',
    'hello world',
    'export function verifyToken(token: string): Claims | undefined {\n  return decode(token);\n}\n',
    '    indented\t\tand   spaced   text 12345678 and ünïcödé ✓ symbols !@#$%^&*()',
    'readFileSync createHTTPServer XMLHttpRequest snake_case_name',
    'astral characters 😀🚀 and CJK 日本語 and a lone \ud83d surrogate',
    'windows\r\nline endings\r\nand a bare\rreturn'
  ];

  it('counts exactly what the canonical TypeScript counter counts', { skip }, () => {
    const out = run('import json,sys; from ledger_tokens import count_tokens; print(json.dumps([count_tokens(s) for s in json.load(sys.stdin)]))', JSON.stringify(samples));
    assert.deepEqual(JSON.parse(out), samples.map(countTokens));
  });

  it('writes lines the real validator accepts, and drops the ones it should', { skip }, () => {
    const path = join(dir, 'python.jsonl');
    const script = [
      'from ledger import ledger_from_env',
      'r = ledger_from_env("skills", "heuristic-v1")',
      'r.record("list_skills", 120.5, baseline=900, meta={"skills": 6, "found": True, "note": "x" * 500, "bad key": 1, "nested": {"a": 1}})',
      'r.record("get_skill", 40, baseline=0, task="task-9")',
      'r.record("route_skill", 7)',
      'r.record("has spaces", 1)',
      'r.record("route_skill", -1)',
      'print(r.dropped)'
    ].join('\n');
    const dropped = run(script, '', { CTX_LEDGER_FILE: path, CTX_LEDGER_SESSION: 'py-session' });
    assert.equal(dropped.trim(), '2');
    const { events, problems } = readLedger(path);
    assert.deepEqual(problems, []);
    assert.equal(events.length, 3);
    assert.deepEqual(events.map((e) => [e.layer, e.kind, e.sent, e.baseline]), [
      ['skills', 'list_skills', 121, 900],
      ['skills', 'get_skill', 40, 0],
      ['skills', 'route_skill', 7, undefined]
    ]);
    assert.equal(events[0]!.session, 'py-session');
    assert.equal(events[1]!.task, 'task-9');
    assert.equal((events[0]!.meta!.note as string).length, 128);
  });
});

describe('vendored copies', () => {
  // A layer that is checked out next to ctx-ledger must hold a byte-identical copy of each file listed for it.
  const copies: Record<string, Record<string, string>> = {
    'mcp-gate': { 'src/ledger.ts': 'ledger.ts', 'src/ledger-tokens.ts': 'ledger-tokens.ts' },
    'lean-context': { 'src/ledger.ts': 'ledger.ts' },
    'agent-orchestrator': { 'src/ledger.ts': 'ledger.ts', 'src/ledger-tokens.ts': 'ledger-tokens.ts' },
    'skills-router': { 'ts-mcp-server/src/ledger.ts': 'ledger.ts', 'ts-mcp-server/src/ledger-tokens.ts': 'ledger-tokens.ts' }
  };

  for (const [repo, files] of Object.entries(copies)) {
    const root = resolve(siblings, repo);
    for (const [path, source] of Object.entries(files)) {
      it(`${repo}/${path} is identical to canonical/${source}`, { skip: !existsSync(root) && `${repo} is not checked out next to ctx-ledger` }, () => {
        const copy = resolve(root, path);
        assert.ok(existsSync(copy), `${repo}/${path} is missing: copy canonical/${source} there`);
        assert.equal(lf(readFileSync(copy, 'utf8')), canonical(source), `${repo}/${path} has drifted from canonical/${source}`);
      });
    }
  }
});

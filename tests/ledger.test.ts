import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { Ledger, MAX_LINE_BYTES, LedgerError, SCHEMA_VERSION, formatReport, parseEvent, parseLines, readLedger, summarize } from '../src/index.ts';
import type { LedgerEvent } from '../src/index.ts';

const dir = mkdtempSync(join(tmpdir(), 'ctx-ledger-'));
after(() => rmSync(dir, { recursive: true, force: true }));

const base = { session: 's1', layer: 'gate', kind: 'route', sent: 100, baseline: 400, counter: 'heuristic-v1' } as const;
const event = (over: Partial<LedgerEvent> = {}): LedgerEvent => ({ v: SCHEMA_VERSION, ts: '2026-11-26T09:00:00.000Z', ...base, ...over });

describe('event validation', () => {
  it('accepts a minimal event and a full one', () => {
    assert.deepEqual(parseEvent(event()), event());
    const full = event({ task: 'task-7', meta: { outcome: 'empty', enabled: 3, hit: true } });
    assert.deepEqual(parseEvent(full), full);
  });

  it('rejects unknown fields, so content cannot ride along under a new key', () => {
    assert.throws(() => parseEvent({ ...event(), prompt: 'secret task text' }), /unknown field "prompt"/);
  });

  it('rejects long meta strings: the ledger stores facts, not content', () => {
    assert.throws(() => parseEvent(event({ meta: { text: 'x'.repeat(129) } })), /facts, not content/);
  });

  it('rejects nested meta values', () => {
    assert.throws(() => parseEvent({ ...event(), meta: { nested: { a: 1 } } }), /string, number or boolean/);
  });

  it('rejects ids that look like paths or sentences', () => {
    assert.throws(() => parseEvent(event({ session: 'C:\\Users\\someone\\repo' })), /session must be a short id/);
    assert.throws(() => parseEvent(event({ task: 'fix the login bug' })), /task must be a short id/);
  });

  it('rejects negative, fractional and non-numeric counts', () => {
    for (const sent of [-1, 1.5, '10', Number.NaN]) assert.throws(() => parseEvent({ ...event(), sent }), LedgerError);
  });

  it('rejects another schema version instead of guessing', () => {
    assert.throws(() => parseEvent({ ...event(), v: 2 }), /unsupported schema version 2/);
  });

  it('rejects timestamps without a UTC marker', () => {
    assert.throws(() => parseEvent({ ...event(), ts: '2026-11-26T09:00:00' }), /ISO-8601 UTC/);
  });
});

describe('Ledger.record', () => {
  it('appends one line per event and fills in v and ts', () => {
    const path = join(dir, 'a', 'nested', 'l.jsonl');
    const ledger = new Ledger(path);
    assert.deepEqual(ledger.record(base), { ok: true });
    assert.deepEqual(ledger.record({ ...base, kind: 'tools_list' }), { ok: true });
    const lines = readFileSync(path, 'utf8').trimEnd().split('\n');
    assert.equal(lines.length, 2);
    const first = JSON.parse(lines[0]!);
    assert.equal(first.v, SCHEMA_VERSION);
    assert.match(first.ts, /Z$/);
  });

  it('never throws: an invalid event comes back as a result and writes nothing', () => {
    const path = join(dir, 'invalid.jsonl');
    const result = new Ledger(path).record({ ...base, session: 'has spaces' });
    assert.equal(result.ok, false);
    assert.equal(readLedger(path).events.length, 0);
  });

  it('never throws when the path cannot be written', () => {
    const blocker = join(dir, 'file-not-dir');
    writeFileSync(blocker, '');
    const result = new Ledger(join(blocker, 'x.jsonl')).record(base);
    assert.equal(result.ok, false);
  });

  it('refuses a line over the size cap, which would no longer append atomically', () => {
    // 128 characters pass the meta limit, but at 3 bytes each in UTF-8 twelve of them exceed the line cap.
    const meta = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`k${i}`, '€'.repeat(128)]));
    const path = join(dir, 'big.jsonl');
    const result = new Ledger(path).record({ ...base, meta });
    assert.equal(result.ok, false);
    assert.match((result as { error: string }).error, new RegExp(String(MAX_LINE_BYTES)));
  });
});

describe('reading', () => {
  it('skips and reports bad lines instead of guessing what they meant', () => {
    const text = [JSON.stringify(event()), 'not json', JSON.stringify({ ...event(), sent: -4 }), JSON.stringify(event({ kind: 'x' }))].join('\n') + '\n';
    const { events, problems } = parseLines(text);
    assert.equal(events.length, 2);
    assert.deepEqual(problems.map((p) => p.line), [2, 3]);
  });

  it('names a torn last line as possibly still being written', () => {
    const text = `${JSON.stringify(event())}\n{"v":1,"ts":`;
    const { events, problems } = parseLines(text);
    assert.equal(events.length, 1);
    assert.match(problems[0]!.message, /writer may still be running/);
  });

  it('treats a missing file as an empty ledger', () => {
    assert.deepEqual(readLedger(join(dir, 'does-not-exist.jsonl')), { events: [], problems: [] });
  });
});

describe('summarize', () => {
  it('sums per layer and in total', () => {
    const [report] = summarize([event(), event({ sent: 50, baseline: 150 }), event({ layer: 'context', sent: 10, baseline: 90 })]);
    const gate = report!.rows.find((row) => row.layer === 'gate')!;
    assert.deepEqual([gate.calls, gate.sent, gate.baseline, gate.saved], [2, 150, 550, 400]);
    assert.equal(report!.total.saved, 480);
    assert.equal(report!.total.savedFraction, 480 / 640);
  });

  it('does not clamp a layer that cost more than it saved', () => {
    const [report] = summarize([event({ sent: 300, baseline: 100 })]);
    assert.equal(report!.total.saved, -200);
    assert.equal(report!.total.savedFraction, -2);
  });

  it('keeps calls without a baseline out of every saving', () => {
    const noBaseline = event({ sent: 5000 });
    delete noBaseline.baseline;
    const [report] = summarize([event({ sent: 100, baseline: 400 }), noBaseline]);
    assert.equal(report!.total.sent, 5100);
    assert.equal(report!.total.unbaselinedCalls, 1);
    assert.equal(report!.total.saved, 300);
    assert.equal(report!.total.savedFraction, 0.75);
  });

  it('lets a call with baseline 0 lower the saving, where an absent baseline would hide its cost', () => {
    const listing = event({ kind: 'tools_list', sent: 100, baseline: 1000 });
    const extra = event({ kind: 'route', sent: 200, baseline: 0 });
    const hidden = event({ kind: 'route', sent: 200 });
    delete hidden.baseline;
    assert.equal(summarize([listing, extra])[0]!.total.saved, 700);
    assert.equal(summarize([listing, hidden])[0]!.total.saved, 900);
  });

  it('reports n/a, not 0%, when nothing has a baseline', () => {
    const noBaseline = event();
    delete noBaseline.baseline;
    const [report] = summarize([noBaseline]);
    assert.equal(report!.total.savedFraction, undefined);
    assert.match(formatReport([report!]), /n\/a/);
  });

  it('never adds token counts from different counters', () => {
    const reports = summarize([event({ counter: 'heuristic-v1' }), event({ counter: 'o200k_base' }), event({ counter: 'o200k_base' })]);
    assert.deepEqual(reports.map((r) => [r.counter, r.total.calls]), [['heuristic-v1', 1], ['o200k_base', 2]]);
  });

  it('counts a task as across layers only when two layers share its id', () => {
    const [report] = summarize([
      event({ task: 't1', layer: 'gate' }),
      event({ task: 't1', layer: 'context' }),
      event({ task: 't2', layer: 'gate' }),
      event({ task: 't2', layer: 'gate' })
    ]);
    assert.equal(report!.tasksAcrossLayers, 1);
  });

  it('filters by session and by start date', () => {
    const events = [event({ session: 'a' }), event({ session: 'b', ts: '2026-11-20T00:00:00.000Z' })];
    assert.equal(summarize(events, { session: 'a' })[0]!.total.calls, 1);
    assert.equal(summarize(events, { since: '2026-11-25' })[0]!.total.calls, 1);
    assert.deepEqual(summarize(events, { session: 'nobody' }), []);
  });
});

describe('cli', () => {
  const cli = join(import.meta.dirname, '..', 'src', 'cli.ts');
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });

  it('prints a table and exits 0, reporting skipped lines on stderr', () => {
    const path = join(dir, 'cli.jsonl');
    new Ledger(path).record(base);
    appendFileSync(path, 'garbage\n');
    const result = run('report', '--file', path);
    assert.equal(result.status, 0);
    assert.match(result.stdout, /Counter heuristic-v1: 1 session\(s\)/);
    assert.match(result.stdout, /75\.0%/);
    assert.match(result.stderr, /Skipped 1 line/);
  });

  it('emits JSON with --json', () => {
    const path = join(dir, 'cli-json.jsonl');
    new Ledger(path).record(base);
    const parsed = JSON.parse(run('report', '--file', path, '--json').stdout);
    assert.equal(parsed.reports[0].total.saved, 300);
  });

  it('exits 2 on a bad date or an unknown flag', () => {
    assert.equal(run('report', '--since', 'yesterday-ish').status, 2);
    assert.equal(run('report', '--nope').status, 2);
  });
});

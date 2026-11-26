import type { LedgerEvent } from './event.ts';

export interface Filter {
  /** Inclusive lower bound, ISO-8601. */
  since?: string;
  session?: string;
}

export interface Row {
  layer: string;
  calls: number;
  sent: number;
  /** Baseline of the calls that have one. */
  baseline: number;
  /** `sent` of those same calls, so a saving is never computed against a baseline that does not exist. */
  sentBaselined: number;
  /** Calls with no honest baseline: their tokens are counted in `sent` and left out of every saving. */
  unbaselinedCalls: number;
  /** `baseline - sentBaselined`. Negative when the layer cost more than it saved; it is never clamped. */
  saved: number;
  /** `saved / baseline`, or undefined when no call has a baseline. */
  savedFraction?: number;
}

export interface CounterReport {
  counter: string;
  rows: Row[];
  total: Row;
  sessions: number;
  /** Tasks that have events from more than one layer: the proof the layers were used together. */
  tasksAcrossLayers: number;
}

function emptyRow(layer: string): Row {
  return { layer, calls: 0, sent: 0, baseline: 0, sentBaselined: 0, unbaselinedCalls: 0, saved: 0 };
}

function add(row: Row, event: LedgerEvent): void {
  row.calls += 1;
  row.sent += event.sent;
  if (event.baseline === undefined) {
    row.unbaselinedCalls += 1;
    return;
  }
  row.baseline += event.baseline;
  row.sentBaselined += event.sent;
}

function finish(row: Row): Row {
  row.saved = row.baseline - row.sentBaselined;
  if (row.baseline > 0) row.savedFraction = row.saved / row.baseline;
  return row;
}

/**
 * Sums events per counter and layer. Token counts from different counters are never added together:
 * a heuristic estimate and a real tokenizer are different units, so each counter gets its own report.
 */
export function summarize(events: readonly LedgerEvent[], filter: Filter = {}): CounterReport[] {
  const since = filter.since === undefined ? undefined : Date.parse(filter.since);
  const kept = events.filter((event) => (since === undefined || Date.parse(event.ts) >= since) && (filter.session === undefined || event.session === filter.session));

  const byCounter = new Map<string, LedgerEvent[]>();
  for (const event of kept) {
    const list = byCounter.get(event.counter) ?? [];
    list.push(event);
    byCounter.set(event.counter, list);
  }

  return [...byCounter.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([counter, list]) => {
      const layers = new Map<string, Row>();
      const total = emptyRow('all layers');
      const sessions = new Set<string>();
      const layersOfTask = new Map<string, Set<string>>();
      for (const event of list) {
        const row = layers.get(event.layer) ?? emptyRow(event.layer);
        add(row, event);
        layers.set(event.layer, row);
        add(total, event);
        sessions.add(event.session);
        if (event.task !== undefined) {
          const seen = layersOfTask.get(event.task) ?? new Set<string>();
          seen.add(event.layer);
          layersOfTask.set(event.task, seen);
        }
      }
      return {
        counter,
        rows: [...layers.values()].sort((a, b) => a.layer.localeCompare(b.layer)).map(finish),
        total: finish(total),
        sessions: sessions.size,
        tasksAcrossLayers: [...layersOfTask.values()].filter((seen) => seen.size > 1).length
      };
    });
}

const n = (value: number): string => value.toLocaleString('en-US');
const pct = (row: Row): string => (row.savedFraction === undefined ? 'n/a' : `${(row.savedFraction * 100).toFixed(1)}%`);

export function formatReport(reports: readonly CounterReport[]): string {
  if (reports.length === 0) return 'No events.';
  const blocks = reports.map((report) => {
    const header = ['layer', 'calls', 'sent', 'baseline', 'saved', 'saved %', 'no baseline'];
    const body = [...report.rows, report.total].map((row) => [
      row.layer,
      n(row.calls),
      n(row.sent),
      n(row.baseline),
      n(row.saved),
      pct(row),
      n(row.unbaselinedCalls)
    ]);
    const widths = header.map((title, column) => Math.max(title.length, ...body.map((line) => line[column]!.length)));
    const render = (cells: string[]): string => cells.map((cell, column) => (column === 0 ? cell.padEnd(widths[0]!) : cell.padStart(widths[column]!))).join('  ');
    const lines = [
      `Counter ${report.counter}: ${report.sessions} session(s), ${report.tasksAcrossLayers} task(s) seen by more than one layer`,
      render(header),
      render(widths.map((width) => '-'.repeat(width))),
      ...body.slice(0, -1).map(render),
      render(widths.map((width) => '-'.repeat(width))),
      render(body.at(-1)!)
    ];
    return lines.join('\n');
  });
  return `${blocks.join('\n\n')}\n\n"saved" counts only calls that have a baseline, and is negative where a layer cost more than it saved.`;
}

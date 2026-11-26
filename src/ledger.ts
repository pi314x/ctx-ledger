import { appendFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { LedgerError, MAX_LINE_BYTES, SCHEMA_VERSION, parseEvent, type LedgerEvent } from './event.ts';

export type NewEvent = Omit<LedgerEvent, 'v' | 'ts'> & { ts?: string };

export type RecordResult = { ok: true } | { ok: false; error: string };

/**
 * Appends events to a JSONL file, one `write` per line. A line is capped at `MAX_LINE_BYTES` so that
 * concurrent writers using `O_APPEND` do not interleave inside a line. Recording never throws: a layer must
 * not fail a tool call because its accounting failed, so the caller gets a result to log or ignore.
 */
export class Ledger {
  readonly path: string;

  constructor(path: string) {
    this.path = path;
  }

  record(event: NewEvent): RecordResult {
    try {
      const checked = parseEvent({ v: SCHEMA_VERSION, ...event, ts: event.ts ?? new Date().toISOString() });
      const line = `${JSON.stringify(checked)}\n`;
      if (Buffer.byteLength(line) > MAX_LINE_BYTES) throw new LedgerError(`event is larger than ${MAX_LINE_BYTES} bytes`);
      mkdirSync(dirname(this.path), { recursive: true });
      appendFileSync(this.path, line, 'utf8');
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }
}

export interface ReadProblem {
  line: number;
  message: string;
}

export interface ReadResult {
  events: LedgerEvent[];
  /** Lines that were skipped. A reader reports them and never guesses what they meant. */
  problems: ReadProblem[];
}

export function parseLines(text: string): ReadResult {
  const events: LedgerEvent[] = [];
  const problems: ReadProblem[] = [];
  const lines = text.split('\n');
  lines.forEach((line, index) => {
    if (line.trim() === '') return;
    try {
      events.push(parseEvent(JSON.parse(line)));
    } catch (error) {
      const torn = index === lines.length - 1 && !text.endsWith('\n');
      const message = error instanceof SyntaxError ? (torn ? 'unfinished last line (a writer may still be running)' : 'not valid JSON') : (error as Error).message;
      problems.push({ line: index + 1, message });
    }
  });
  return { events, problems };
}

export function readLedger(path: string): ReadResult {
  if (!existsSync(path)) return { events: [], problems: [] };
  return parseLines(readFileSync(path, 'utf8'));
}

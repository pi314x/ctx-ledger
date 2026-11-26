export const SCHEMA_VERSION = 1;

/** Layers that ship today. The field stays an open string so a fifth layer needs no release of this package. */
export const KNOWN_LAYERS = ['gate', 'context', 'skills', 'orchestrator'] as const;

export const MAX_LINE_BYTES = 4096;
const MAX_ID = 128;
const MAX_META_KEYS = 12;
const MAX_META_VALUE = 128;

export type MetaValue = string | number | boolean;

export interface LedgerEvent {
  v: typeof SCHEMA_VERSION;
  /** ISO-8601 UTC, e.g. 2026-11-26T09:30:00.000Z. */
  ts: string;
  /** Opaque id of one agent session, chosen by whoever owns it. Never a user name or a path. */
  session: string;
  layer: string;
  /** What the layer did: `tools_list`, `route`, `ctx_search`, `skill_get`, `delegate`. */
  kind: string;
  /** Tokens actually sent to the model for this call. */
  sent: number;
  /** Tokens the naive alternative would have sent. Absent when the layer has no honest baseline for this kind. */
  baseline?: number;
  /** Name of the token counting method that produced `sent` and `baseline`, e.g. `heuristic-v1`. */
  counter: string;
  /** Opaque correlation id: the same task id on events of different layers ties them together. */
  task?: string;
  /** Small scalar facts (`outcome: "empty"`, `enabled: 3`). Never content. */
  meta?: Record<string, MetaValue>;
}

export class LedgerError extends Error {}

const ID = /^[A-Za-z0-9][A-Za-z0-9._:\-]*$/;

function fail(message: string): never {
  throw new LedgerError(message);
}

function checkId(field: string, value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_ID || !ID.test(value)) {
    fail(`${field} must be a short id of letters, digits and . _ : - (got ${typeof value === 'string' ? `"${value.slice(0, 24)}"` : typeof value})`);
  }
  return value;
}

function checkCount(field: string, value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) fail(`${field} must be a non-negative integer`);
  return value;
}

/** Validates unknown input and returns a normalised event. Throws `LedgerError` naming the first problem. */
export function parseEvent(input: unknown): LedgerEvent {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) fail('an event must be a JSON object');
  const raw = input as Record<string, unknown>;

  if (raw.v !== SCHEMA_VERSION) fail(`unsupported schema version ${String(raw.v)}; this build reads ${SCHEMA_VERSION}`);
  const allowed = new Set(['v', 'ts', 'session', 'layer', 'kind', 'sent', 'baseline', 'counter', 'task', 'meta']);
  for (const key of Object.keys(raw)) if (!allowed.has(key)) fail(`unknown field "${key}"`);

  if (typeof raw.ts !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(raw.ts) || Number.isNaN(Date.parse(raw.ts))) {
    fail('ts must be an ISO-8601 UTC timestamp ending in Z');
  }

  const event: LedgerEvent = {
    v: SCHEMA_VERSION,
    ts: raw.ts,
    session: checkId('session', raw.session),
    layer: checkId('layer', raw.layer),
    kind: checkId('kind', raw.kind),
    sent: checkCount('sent', raw.sent),
    counter: checkId('counter', raw.counter)
  };
  if (raw.baseline !== undefined) event.baseline = checkCount('baseline', raw.baseline);
  if (raw.task !== undefined) event.task = checkId('task', raw.task);

  if (raw.meta !== undefined) {
    if (typeof raw.meta !== 'object' || raw.meta === null || Array.isArray(raw.meta)) fail('meta must be an object');
    const entries = Object.entries(raw.meta as Record<string, unknown>);
    if (entries.length > MAX_META_KEYS) fail(`meta holds at most ${MAX_META_KEYS} keys`);
    const meta: Record<string, MetaValue> = {};
    for (const [key, value] of entries) {
      checkId(`meta key "${key.slice(0, 24)}"`, key);
      if (typeof value === 'string') {
        if (value.length > MAX_META_VALUE) fail(`meta.${key} is longer than ${MAX_META_VALUE} characters; the ledger stores facts, not content`);
      } else if (typeof value !== 'number' && typeof value !== 'boolean') {
        fail(`meta.${key} must be a string, number or boolean`);
      }
      meta[key] = value;
    }
    event.meta = meta;
  }
  return event;
}

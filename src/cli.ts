#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { readLedger } from './ledger.ts';
import { formatReport, summarize } from './report.ts';

const USAGE = `ctx-ledger report [--file <path>] [--since <iso-date>] [--session <id>] [--json]

The file defaults to $CTX_LEDGER_FILE, then ./ctx-ledger.jsonl.`;

function main(argv: string[]): number {
  const [command, ...rest] = argv;
  if (command !== 'report') {
    process.stderr.write(`${USAGE}\n`);
    return command === undefined || command === '--help' ? 0 : 2;
  }

  let values;
  try {
    ({ values } = parseArgs({
      args: rest,
      options: {
        file: { type: 'string' },
        since: { type: 'string' },
        session: { type: 'string' },
        json: { type: 'boolean', default: false }
      },
      strict: true
    }));
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n${USAGE}\n`);
    return 2;
  }

  if (values.since !== undefined && Number.isNaN(Date.parse(values.since))) {
    process.stderr.write(`--since must be a date such as 2026-11-01 or 2026-11-01T08:00:00Z\n`);
    return 2;
  }

  const path = values.file ?? process.env.CTX_LEDGER_FILE ?? 'ctx-ledger.jsonl';
  const { events, problems } = readLedger(path);
  const reports = summarize(events, { since: values.since, session: values.session });

  process.stdout.write(values.json ? `${JSON.stringify({ reports, skippedLines: problems }, null, 2)}\n` : `${formatReport(reports)}\n`);
  if (problems.length > 0) {
    process.stderr.write(`\nSkipped ${problems.length} line(s) in ${path}:\n`);
    for (const problem of problems.slice(0, 10)) process.stderr.write(`  line ${problem.line}: ${problem.message}\n`);
    if (problems.length > 10) process.stderr.write(`  ... and ${problems.length - 10} more\n`);
  }
  return 0;
}

process.exitCode = main(process.argv.slice(2));

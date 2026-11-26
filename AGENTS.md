# AGENTS.md

Guidance for agents (and humans) working in this repo.

## What this is

`ctx-ledger` is the shared accounting format of the four context-saving projects next to it (mcp-gate,
lean-context, skills-router, agent-orchestrator): a JSONL event spec (`SPEC.md`), a TypeScript writer and reader,
and a `report` CLI. TypeScript, Node 22.18+, no runtime dependencies.

## Commands

```bash
npm install
npm test             # node:test, offline
npm run typecheck
npm run build
```

## Layout

- `SPEC.md`: the contract. A change to the format changes this file in the same commit and bumps `v`.
- `src/event.ts`: the event type and `parseEvent`, the only validator. Writers and readers both use it.
- `src/ledger.ts`: `Ledger.record` (append) and `readLedger` / `parseLines` (read).
- `src/report.ts`: `summarize` and `formatReport`.
- `src/cli.ts`: `ctx-ledger report`.
- `canonical/ledger.ts`, `canonical/ledger-tokens.ts`: the writer and the `heuristic-v1` counter that each layer copies **byte for byte** (they import only Node built-ins, which is what makes that possible). Edit them here only, then copy them out. `tests/conformance.test.ts` fails when a copy drifts, runs the writer's output through `parseEvent`, checks the counter against lean-context's, and does the same for the Python port in skills-router. A layer is added to its `copies` table when it is wired.
- Not a shared dependency on purpose: the layers have strict lockfiles and ship separately, so the contract is the spec plus these tests.

## Rules that protect the design

- **Counts and ids only.** Never add a field that can hold task text, tool output, arguments or paths. `parseEvent`
  rejects unknown fields on purpose; widening it needs a reason that survives that rule.
- **Recording never throws.** A layer must not fail a tool call because its accounting failed.
- **A line stays within `MAX_LINE_BYTES`.** That is what keeps concurrent appends from interleaving.
- **Never add counts from different counters.** `summarize` groups by `counter`.
- **Never invent or clamp.** No baseline means no saving for that call; a negative saving stays negative.
- **Skipped lines are reported, never repaired.**

## Conventions

- Type stripping only: no parameter properties, enums, namespaces or `import =`. Relative imports end in `.ts`.
- Tests are offline and write only to a temp directory they remove.
- A behaviour that protects the design needs a test that fails when the behaviour is removed. Check it by
  breaking the code once.
- No comments that explain what code does, only why, for a non-obvious constraint.
- Commits, docs and markdown are written in English.

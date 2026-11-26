# ctx-ledger

**One append-only ledger for what each context-saving layer sent a model, against what it would have sent without it.**

[mcp-gate](https://github.com/pi314x/mcp-gate), [lean-context](https://github.com/pi314x/lean-context),
[skills-router](https://github.com/pi314x/skills-router) and
[agent-orchestrator](https://github.com/pi314x/agent-orchestrator) each measure their own saving, in their own format, in their own
benchmark. None of them can answer the question a user actually has: *what did this task cost with the stack,
and what would it have cost without?* ctx-ledger is the shared format that makes that question answerable.

```
mcp-gate ──┐
lean-context ──┤  one JSON line per call   ┌────────────────┐
skills-router ──┼─────────────────────────► │ ctx-ledger.jsonl │ ──► ctx-ledger report
orchestrator ──┘   sent, baseline, counter  └────────────────┘
```

It has no runtime dependencies and stores **counts and ids only**: no task text, no tool output, no paths.

## Use it

```ts
import { Ledger } from 'ctx-ledger';

const ledger = new Ledger(process.env.CTX_LEDGER_FILE ?? 'ctx-ledger.jsonl');
ledger.record({ session: 's-4f2a', layer: 'gate', kind: 'route', sent: 2390, baseline: 7387, counter: 'heuristic-v1', task: 't-91' });
```

`record` never throws. It returns `{ ok: false, error }` instead, because a layer must not fail a tool call over
its own accounting.

```bash
ctx-ledger report --file ctx-ledger.jsonl [--since 2026-11-01] [--session s-4f2a] [--json]
```

```
Counter heuristic-v1: 1 session(s), 1 task(s) seen by more than one layer
layer       calls  sent  baseline  saved  saved %  no baseline
----------  -----  ----  --------  -----  -------  -----------
context         1    10        90     80    88.9%            0
gate            1   100       400    300    75.0%            0
----------  -----  ----  --------  -----  -------  -----------
all layers      2   110       490    380    77.6%            0

"saved" counts only calls that have a baseline, and is negative where a layer cost more than it saved.
```

Writers in other languages follow [SPEC.md](SPEC.md); it is a few lines of JSON per call.

## Who writes to it

Each layer writes when `CTX_LEDGER_FILE` is set and does nothing otherwise. `CTX_LEDGER_SESSION` and `CTX_LEDGER_TASK` let a host that launches several layers give them one session or task id; without them each process is its own session and no task spans layers, so the report's "tasks seen by more than one layer" stays at zero.

| Layer | Events | Baseline |
|---|---|---|
| [mcp-gate](https://github.com/pi314x/mcp-gate) | `tools_list`, `route`, `capsule` | every tool the policy allows; `0` for `route` and `capsule` |
| [lean-context](https://github.com/pi314x/lean-context) | one per `ctx_*` call | its own accounting; `0` for `ctx_expand` |
| [skills-router](https://github.com/pi314x/skills-router) (Python and TypeScript) | `list_skills`, `route_skill`, `get_skill` | all procedures inline; `0` for the other two |
| [agent-orchestrator](https://github.com/pi314x/agent-orchestrator) | one per tool call (`delegate` with job facts) | none: no honest naive twin |

A baseline of `0` is not the same as no baseline: it marks a call that only adds cost inside a flow whose baseline another call already carries, so its tokens lower the saving. The Java build of skills-router does not write yet.

### Putting the four together

A host gives the layers one session by putting the same variables in the `env` of each server it launches (an MCP client config such as `.mcp.json`):

```json
{
  "mcpServers": {
    "lean-context": { "command": "node", "args": ["lean-context/dist/index.js"],
                      "env": { "CTX_LEDGER_FILE": "ctx-ledger.jsonl", "CTX_LEDGER_SESSION": "work-1" } },
    "mcp-gate":     { "command": "node", "args": ["mcp-gate/dist/index.js"],
                      "env": { "CTX_LEDGER_FILE": "ctx-ledger.jsonl", "CTX_LEDGER_SESSION": "work-1" } }
  }
}
```

`CTX_LEDGER_TASK` ties events to one task; a host that starts a new task restarts the servers with a new value, or leaves it unset, because the servers read it once at start. [`examples/stack-demo.ts`](examples/stack-demo.ts) does this for all four servers at once from sibling checkouts, drives one task through them over stdio and prints the report. This is its real output (no model and no network; the orchestrator runs its mock runner):

```
9 events from 4 layers, 0 skipped lines

Counter heuristic-v1: 1 session(s), 1 task(s) seen by more than one layer
layer         calls   sent  baseline   saved  saved %  no baseline
------------  -----  -----  --------  ------  -------  -----------
context           2    773     2,752   1,979    71.9%            0
gate              3  2,115       460  -1,655  -359.8%            0
orchestrator      1    380         0       0      n/a            1
skills            3  1,470     3,637   2,167    59.6%            0
------------  -----  -----  --------  ------  -------  -----------
all layers        9  4,738     6,849   2,491    36.4%            1
```

Read the gate row as the honest result it is, not a defect: the demo's downstream server has a few tiny tools, so the gate's own six definitions cost more than the tools it hides. mcp-gate's README says the same, and its saving appears with a long tool list. The orchestrator row has no baseline by design, so it shows a cost and no saving. The skills and context rows are consistent with those projects' own benchmarks, on a six-skill catalog and a bundled fixture.

The layers do not depend on this package. [`canonical/`](canonical) holds the writer and the `heuristic-v1` counter, which import only Node built-ins; each layer carries a byte-identical copy, and `npm test` here fails if one drifts, runs every writer's output through the real validator and compares the counters, including the Python port. A layer that is not checked out next to this repository is skipped.

## What it refuses to do

- **Mix units.** Token counts from different counters are reported separately, never added.
- **Invent a baseline.** A call without an honest baseline is counted as sent and left out of every saving; a call that only adds cost says so with a baseline of `0`.
- **Flatter the result.** A layer that cost more than it saved shows a negative saving; nothing is clamped to zero.
- **Store content.** Ids are short and restricted, `meta` values are scalars of at most 128 characters, and unknown
  fields are rejected.

## Development

```bash
npm install
npm test            # node:test, offline, no dependencies beyond TypeScript for the typecheck
npm run typecheck
npm run build
```

Node 22.18 or newer: the sources are TypeScript run directly by Node (type stripping), so they use no
parameter properties, enums or namespaces. `erasableSyntaxOnly` enforces it.

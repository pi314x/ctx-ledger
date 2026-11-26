# ctx-ledger event format, version 1

A ledger is a UTF-8 text file with one JSON object per line (JSONL), append-only. Any language can write one: a
writer needs `json` and `open(..., "a")`. This document is the contract; the TypeScript package is one
implementation of it.

## An event

```json
{"v":1,"ts":"2026-11-26T09:30:00.123Z","session":"s-4f2a","layer":"gate","kind":"route","sent":2390,"baseline":7387,"counter":"o200k_base-x1.2","task":"t-91","meta":{"enabled":3}}
```

| Field | Type | Required | Meaning |
|---|---|---|---|
| `v` | `1` | yes | Schema version. A reader refuses any other value. |
| `ts` | string | yes | ISO-8601 UTC ending in `Z`. |
| `session` | id | yes | Opaque id of one agent session. |
| `layer` | id | yes | Who wrote it. Today `gate`, `context`, `skills`, `orchestrator`; any other id is allowed. |
| `kind` | id | yes | What the layer did: `tools_list`, `route`, `ctx_search`, `skill_get`, `delegate`. |
| `sent` | integer >= 0 | yes | Tokens actually sent to the model for this call. |
| `baseline` | integer >= 0 | no | Tokens the naive alternative would have sent. Omit it when there is no honest baseline. |
| `counter` | id | yes | The token-counting method that produced `sent` and `baseline`. |
| `task` | id | no | Opaque correlation id shared by events of different layers working on the same task. |
| `meta` | object | no | At most 12 keys; values are strings (128 characters or fewer), numbers or booleans. |

An *id* matches `^[A-Za-z0-9][A-Za-z0-9._:-]*$` and is at most 128 characters. That rules out paths, sentences and
anything with spaces on purpose: **the ledger holds counts and ids, never content.** No task text, no tool
arguments, no file paths, no tool output. A reader rejects unknown top-level fields so content cannot be added
under a new key.

## Rules for writers

1. **Append one whole line per `write`**, ending in `\n`, with the file opened in append mode. Keep a line at 4096
   bytes or fewer so concurrent writers do not interleave inside a line.
2. **Never fail the host because accounting failed.** If a line cannot be written, drop it and carry on.
3. **Measure `sent` and `baseline` with the same counter.** Say which one in `counter`.
4. **Omit `baseline` instead of inventing one.** Calls without a baseline are listed separately in a report and
   never enter a saving.
5. **Write `baseline: 0` for a call that only adds cost.** When one call carries the baseline for a flow (a listing
   that replaces every tool definition) and a later call is extra work inside that flow (a routing answer, a fetch of
   more output already counted in full), the later call's baseline is `0`, not absent. A zero baseline makes its tokens
   reduce the saving; an absent one would hide them and overstate it. Absent means "this layer makes no saving claim
   for the call"; zero means "this call replaces nothing".
6. **Do not clamp.** A call that sent more than its baseline is written as it is; the report shows the negative
   saving.

## Rules for readers

1. Skip a line that is not valid and say so, with its line number. Do not guess what it meant.
2. A last line without `\n` may be a writer in the middle of a write; report it as such.
3. Never add token counts from different `counter` values. They are different units.
4. Compute a saving only over the calls that have a baseline: `saved = sum(baseline) - sum(sent)` over those calls.

## Where each layer writes

| Layer | `kind` examples | `baseline` |
|---|---|---|
| `gate` (mcp-gate) | `tools_list`, `route`, `capsule` | `tools_list`: every tool the policy lets through, which is what a client would otherwise be sent (denied tools are left out). `route` and `capsule`: `0` |
| `context` (lean-context) | `ctx_search`, `ctx_run`, `ctx_expand` | its own accounting baseline (see its `docs/accounting.md`); `ctx_expand` is `0` |
| `skills` (skills-router) | `list_skills`, `route_skill`, `get_skill` | `list_skills`: the tokens of all skill bodies inline. `route_skill` and `get_skill`: `0` |
| `orchestrator` (agent-orchestrator) | one per tool call: the tool's name, `delegate` with job facts | omitted: a sub-agent's work has no honest naive twin |

A `tools_list` event is one listing, not one model request: a client that resends the list on every request pays
that amount each time until the list changes, and the ledger does not multiply it.

The `task` id is how a report can show one task crossing layers. The caller that starts a task chooses it and
passes it down; a layer that is not given one omits the field.

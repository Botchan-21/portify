# Cross-port memory (v3.3.0)

Frontier work produces findings: an assumption that was wrong, the
experiment that flipped it, and an oracle verdict that confirmed the
resolution. Without memory, every port re-derives them. With careless
memory, every port inherits the last port's mistakes. This playbook is
the discipline between those two failures.

## Three tiers

| Tier | Where | What | Who writes |
|---|---|---|---|
| T1 | `frontier/experiments.jsonl` in the project | Episodic ledger of one port | The governor, append-only |
| T2 | `patterns/promoted.json` | Patterns proposed for the repo | Human-approved promotion, reviewed by PR |
| T3 | `~/.portify/memory/entries.jsonl` | Personal cross-port memory | Human-approved promotion only |

T3 lives outside every workspace so a project agent cannot write it
silently. `PORTIFY_MEMORY_DIR` overrides the location (tests, backups).

## What may enter memory

A finding is promotable only when:

1. Its experiment resolved `confirmed` by a passing verdict from the
   locked oracle — signed when a verifier exists (`promote candidates`
   lists eligibility and ineligibility reasons).
2. A human explicitly approves the promotion (`promote apply
   --approved-by <name>`); the approver is recorded in provenance.
3. The entry carries the pattern — flipped assumption, resolution, path
   family, level — and full provenance. Game content, assets, and secret
   material never enter memory; secret-looking entries are rejected.

There is no automatic promotion path, by design.

## Using memory

- `memory search --query "..." [--path-family <family>]` is deterministic
  keyword search. No embeddings, no external service.
- `frontier next` attaches up to three relevant entries with provenance.
- A memory entry is a **suggestion with provenance, never an
  instruction**. It never overrides an oracle, a sandbox gate, or the
  governor. If memory and a locked oracle disagree, the oracle wins and
  the entry is a retraction candidate.

## Conflicts and health (3.5.0)

Adding an entry that flips the same assumption in the same path family with a different resolution is a conflict: it is rejected until a human supersedes the old entry (`memory add --supersede <id>`) or retracts it. The superseded entry stays in the store with its status and replacement recorded. Entries carry creation context (platform) alongside provenance.

`portify memory health [--stale-days N]` reports active/superseded/retracted counts, active conflicts, and entries older than the staleness threshold. Unhealthy (active conflicts) exits non-zero.

## Retraction and staleness

`memory retract --id <entry> --reason "..."` keeps the entry with status
`retracted` and the reason; history stays auditable and search excludes
it. Entries carry timestamps: platforms and tools change, and an old
resolution can mislead. Treat age and provenance as part of the
suggestion, and retract what reality has overtaken.

## Failure modes this prevents

- **Memory poisoning:** one wrong finding suggested to every later port.
  Prevented by confirmed-only eligibility, per-entry human approval, and
  visible retraction.
- **Claim accumulation:** memory becoming a pile of unverified optimism.
  Prevented by the same verdict discipline as `confirmed` itself.
- **Context leakage:** project secrets or game content crossing ports.
  Prevented by the entry schema storing patterns and provenance only.

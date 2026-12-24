# AGENTS.md — Portify entry catalog

`portify` is a **zero-dependency Node.js 20+ ESM** Agent Skill + deterministic CLI for gated cross-platform game porting. This file only routes; content lives on the shelves it points to. Repo map in one screen: [CONTEXT.md](./CONTEXT.md).

## Where to go

| Task | Read | Do not load |
| --- | --- | --- |
| Run a port as the agent | [SKILL.md](./SKILL.md), then pick **one** playbook via [references/CONTEXT.md](./references/CONTEXT.md) | All of `references/`; `SPEC.md` unless a contract detail is disputed |
| Change CLI behavior | [map/effects/CONTEXT.md](./map/effects/CONTEXT.md), then [commands/CONTEXT.md](./commands/CONTEXT.md) / [lib/CONTEXT.md](./lib/CONTEXT.md) | Playbooks unrelated to the gate you touch |
| Change a schema or registry | [map/objects/contracts-and-registries.md](./map/objects/contracts-and-registries.md) | Hand-copied enum lists in docs — registries are the source of truth |
| Add a playbook, shell, or template | [references/CONTEXT.md](./references/CONTEXT.md), [map/objects/shells-and-templates.md](./map/objects/shells-and-templates.md) | — |
| Understand impact before editing | [map/AGENTS.md](./map/AGENTS.md) | The whole tree; the map exists so you do not slurp it |
| Cut a release / bump version | [map/processes/release-and-version-sync.md](./map/processes/release-and-version-sync.md) | — |
| Human onboarding | [README.md](./README.md), [docs/TUTORIAL.md](./docs/TUTORIAL.md) | — |

Name collision, stated once: `REFERENCES.md` is the lineage/attribution essay; `references/` is the playbook shelf. They are different things.

## Non-negotiable rules

1. **Zero external npm dependencies** in core CLI, `lib/`, `scripts/`, and tests.
2. **100% English** across repository code, docs, schemas, and CLI messages.
3. **Never commit copyrighted game assets**, ROMs, ISOs, decrypted executables, or commercial game scripts.
4. **Never treat `skip`, `warn`, or `INCOMPLETE` as `PASSED`**, and never auto-grant `PLAYABLE_OK` without explicit `human_signoff`.
5. **Never hide regressions** in test allowlists — fix the root cause or update the test with a clear explanation.
6. **One home per fact.** A new file must be named in its catalog (`references/CONTEXT.md`, `commands/CONTEXT.md`, `lib/CONTEXT.md`, `map/`, `llms.txt`) in the same change, or the structure gate fails. That is deliberate: catalogs drift silently otherwise.
7. **Runtime paths are stable API.** `bin/ commands/ lib/ schemas/ patterns/ templates/ assets/ scripts/` are referenced by code, installed skills, and external consumers. Do not rename or renumber them for tidiness; see [CONTEXT.md](./CONTEXT.md) for why this repo is a system map, not a numbered pipeline.

## Check before pushing

```bash
npm test
npm run selftest
npm run replay
npm run check:structure
```

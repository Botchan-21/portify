# map/ — Portify system map catalog

This shelf answers two questions without slurping the tree: **what is X** ([objects/CONTEXT.md](./objects/CONTEXT.md), [processes/CONTEXT.md](./processes/CONTEXT.md)) and **what moves if I change X** ([effects/CONTEXT.md](./effects/CONTEXT.md)). Cards cite source (`path:line`) and never restate behavior the source owns; if a card and the code disagree, the code wins and the card is the bug.

How to walk it, the universes, and name collisions: [CONTEXT.md](./CONTEXT.md). Repo-level routing stays in [../AGENTS.md](../AGENTS.md); this catalog is one hop from there.

## Routing

| You are… | Open |
| --- | --- |
| Changing a gate, schema, registry, receipt, or template | [effects/CONTEXT.md](./effects/CONTEXT.md) first, then the card it names |
| Trying to understand a noun (matrix, ledger, evidence…) | [objects/CONTEXT.md](./objects/CONTEXT.md) |
| Trying to understand a flow (doctor→plan, verify→receipt…) | [processes/CONTEXT.md](./processes/CONTEXT.md) |
| Adding a card | Copy the shape of a sibling card; name it in the shelf `CONTEXT.md` in the same change or `npm run check:structure` fails |

## Rules

- `status: verified` requires a date, the tree it was verified against, and citations. Otherwise the card says `status: stale` — an honest stale beats a confident wrong.
- Hits / Does-not-hit is first-order only. "Does not hit" names the obvious next noun that is the **wrong** one.
- No empty shelves, no aspirational cards: a noun that is not wired is labeled ghost in [../CONTEXT.md](../CONTEXT.md), not carded as live.
- The map is checked, not trusted: `npm run check:structure` fails if a card is uncataloged or a card link stops resolving. Line citations can still drift; re-verify load-bearing ones when you touch the cited file.

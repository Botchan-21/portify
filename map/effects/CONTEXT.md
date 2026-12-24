# map/effects/ — change-impact index

"If I am changing X, open these cards before editing." This index points; it does not copy the cards. If the index and a card disagree, fix the card. First-order hits only — the card carries the waterfall.

| Changing… | Open first | Also moves | Check |
| --- | --- | --- | --- |
| A schema field (`schemas/*.json`) | [../objects/contracts-and-registries.md](../objects/contracts-and-registries.md), [../objects/port-contracts.md](../objects/port-contracts.md) | `lib/schema.mjs` validation, `lib/migrate.mjs` (existing projects!), `commands/init.mjs` stamps, demo-port fixture, SPEC | `npm test`, `npm run selftest` |
| Path registry (`patterns/path-registry.json`) | [../objects/contracts-and-registries.md](../objects/contracts-and-registries.md) | Generated blocks in SKILL/SPEC/README/llms/`references/paths.md` (regenerate, never hand-edit), doctor code-origin verdicts | `npm run selftest` (path-consistency control), `npm run check:structure` |
| A matrix gate or `playable_ok` rule | [../objects/verification-matrix.md](../objects/verification-matrix.md) | `lib/matrix.mjs`, `schemas/matrix.schema.json`, verify lane evidence, `commands/validate.mjs` gate-drift list, claims lint | `npm test`, `npm run selftest` |
| Receipt shape or check ids | [../objects/receipts.md](../objects/receipts.md) | `commands/_shared.mjs` writer, `schemas/receipt.schema.json`, dashboard/report readers, evidence attachment | `npm test`, `npm run replay` |
| A doctor probe or feasibility rule | [../processes/doctor-to-plan.md](../processes/doctor-to-plan.md) | `lib/probes/` family module + facade export if public, class profiles, blocker taxonomy in `lib/frontier.mjs`, doctor receipt checks | `npm test` (sabotage case for the old false pass) |
| A verify lane or gate evaluator | [../processes/verify-to-receipt.md](../processes/verify-to-receipt.md), [../objects/verification-matrix.md](../objects/verification-matrix.md) | `commands/verify.mjs` orchestration + `commands/verify/` lane module, the `lib/` evaluator, scenario step types, matrix provenance stamping | `npm test`, `npm run selftest` |
| Frontier governor / ledger / oracle | [../objects/frontier-ledger.md](../objects/frontier-ledger.md), [../objects/oracle-and-verifier.md](../objects/oracle-and-verifier.md) | `lib/frontier-ledger.mjs`, `lib/oracle.mjs`, sandbox gate evidence, promote eligibility, bench scenarios | `npm test`, `npm run selftest` |
| Evidence bundle or tool registry | [../objects/evidence-and-tools.md](../objects/evidence-and-tools.md) | `patterns/tool-registry.json` pins, `lib/evidence.mjs` trust computation, REA adapter mapping, receipt evidence refs | `npm test` |
| A shell/template payload | [../objects/shells-and-templates.md](../objects/shells-and-templates.md) | Template README claims (`[test:<id>]` or `UNVERIFIED`), conformance fixture, `commands/init.mjs`/`template.mjs` wiring, claims lint | `npm test`, `node ./bin/portify.mjs claims lint --templates` |
| Localization gate or extractor | [../../references/localization-3pass.md](../../references/localization-3pass.md) | `lib/loc-gate.mjs`, `lib/loc-extract.mjs`, `schemas/localization.schema.json`, coverage accounting | `npm test` |
| Adding a CLI command | [../../commands/CONTEXT.md](../../commands/CONTEXT.md) | `bin/portify.mjs` dispatch + help, `llms.txt` command list, module catalog | `npm run check:structure`, `npm test` |
| Adding a playbook / lib module / card | [../../references/CONTEXT.md](../../references/CONTEXT.md) / [../../lib/CONTEXT.md](../../lib/CONTEXT.md) / [../AGENTS.md](../AGENTS.md) | Its catalog + `llms.txt` (playbooks) in the same change | `npm run check:structure` |
| Version bump / release | [../processes/release-and-version-sync.md](../processes/release-and-version-sync.md) | `package.json`, `commands/_shared.mjs`, README/SPEC/TUTORIAL/bin headers, CHANGELOG, pilot metrics | Full gate: test + selftest + replay + structure |

## What points in from outside (invisible from inside the tree)

These consumers break silently when paths or contracts move; nothing in the repo references them back:

- **Installed skill copies** on user machines: `SKILL.md` + `references/` layout and playbook filenames are their interface.
- **Existing port projects**: their `port-plan.json` / matrix / receipts were written by older CLIs; schema changes owe them `lib/migrate.mjs` handling or an honest refusal, never a silent reinterpretation.
- **portify-pack** (companion PWA): consumes `recipegame.json` per `schemas/recipegame.schema.json`.
- **Public deep links** to README/SPEC/playbook paths, and other agents' clones of this repo (laptop/Hermes) with their own working trees.
- **Generated shells** already copied into port projects: template fixes do not retro-apply; say so in the changelog when a template bug is fixed.

That inbound list is why runtime paths are stable API ([../../AGENTS.md](../../AGENTS.md) rule 7) and why this restructure added a catalog layer instead of moving folders.

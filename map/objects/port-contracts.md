---
status: verified
verified_at: 2026-12-25
verified_against: 859bfd4 (v3.11.0 tree)
---

# Port contracts — `port-plan.json`, `port-profile.json`, `controls.json`

The typed JSON contracts in a port project root that every verb reads before acting; the plan declares intent, the profile records facts/evidence, controls declare the input layout.

## Why this shape

Artifact-first gating only works if intent is a file a checker can refuse. Free-text plans let an agent claim a path, tier, or localization state that no gate ever evaluated; typed contracts make each declaration (`selected_path`, `code_origin`, performance budget, localization declaration, `min_portify_version`) something `validate`/`doctor`/`verify` can fail by name.

## Shape

- Schemas: [`schemas/port-plan.schema.json`](../../schemas/port-plan.schema.json), [`schemas/port-profile.schema.json`](../../schemas/port-profile.schema.json), [`schemas/controls.schema.json`](../../schemas/controls.schema.json); validation entry [`lib/schema.mjs:217`](../../lib/schema.mjs) (`validateProjectContracts`), enums derived from the path registry at [`lib/schema.mjs:13`](../../lib/schema.mjs), never hand-copied.
- Stamped by `init` at [`commands/init.mjs:345`](../../commands/init.mjs); `init` also stamps the CLI version so `validate` can warn on gate drift and refuse newer-than-CLI projects ([`commands/validate.mjs:64`](../../commands/validate.mjs)).
- Older projects are migrated with provenance, newer schemas refused untouched: [`lib/migrate.mjs:122`](../../lib/migrate.mjs).

## Connected to

- Owns: declared path/packaging/performance/localization intent.
- Owned by: the port project; this repo owns only the schemas and validators.
- Joins: [verification-matrix.md](./verification-matrix.md) (plan expectations feed gate evaluation), [contracts-and-registries.md](./contracts-and-registries.md) (path ids come from the registry).
- Looks like but is not: `recipegame.json` (export artifact for portify-pack, not project state) and `localization.json` (its own contract with coverage accounting).

## If you change this

- Hits: schema + `lib/schema.mjs` + `lib/migrate.mjs` + `init` stamps + `examples/demo-port/` fixture + SPEC, in one change. Existing user projects are the silent consumer; a field rename without migration is a breaking change wearing a patch number.
- Does not hit: the matrix gate set or receipt shape — contracts declare intent, they do not record verdicts.

## Surfaces

Read by nearly every command; written by `init`, the agent/human editing the plan, and `migrate`. See: [`schemas/port-plan.schema.json`](../../schemas/port-plan.schema.json), [../../SPEC.md](../../SPEC.md).

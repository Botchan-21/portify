---
status: verified
verified_at: 2026-12-25
verified_against: 859bfd4 (v3.11.0 tree)
---

# Process: release and version sync

Input: a finished change set on a branch. Output: one version number that agrees everywhere it is stamped, a changelog entry that states breaking verdicts and honest limits, and green checks — merge and publish remain separate human decisions after that.

## Version meaning (owner's rule, do not inflate)

First digit: evolution / direction change / concept-changing decision. Middle digit: large update only. Last digit: patch and small updates. Field-patch material after a large release is a patch (3.10.1, not 3.11.0); combining patch + large material into one middle-digit release is the owner's explicit call, made once with the split alternative stated.

## Movement

1. Bump `package.json` version and `VERSION` in [`commands/_shared.mjs:13`](../../commands/_shared.mjs) together.
2. Update version headers the selftest enforces: `README.md`, `SPEC.md`, `docs/TUTORIAL.md`, `bin/portify.mjs` must contain `v<VERSION>`; `CHANGELOG.md` must contain a `## <VERSION>` section (control at [`commands/selftest.mjs:540`](../../commands/selftest.mjs)). Also update the current-version assertions hardcoded in `test/perf-bifrost.test.mjs` (package version + header check; the old `test/portify.test.mjs` monolith was split in v3.11.1 Phase C) — historical sabotage test names keep their original version.
3. Changelog entry states: what changed, which verdicts break deliberately, what remains `UNMEASURED` (mirrored in `metrics/pilot-<version>.json`), and template fixes that do not retro-apply to copied shells.
4. Catalog sync in the same change: new playbooks/modules/commands/cards named in their catalogs and `llms.txt`; path-registry changes regenerate generated doc blocks.
5. Full gate before asking for merge: `npm test`, `npm run selftest`, `npm run replay`, `npm run check:structure`. CI repeats these on Ubuntu/macOS/Windows × Node 20/22 plus the android-tools job.
6. Merge, then publish the GitHub Release, only on the owner's separate instruction each. A green branch is not a release.

Consumes: the change set, [../effects/CONTEXT.md](../effects/CONTEXT.md) for what else moves. Produces: a releasable tree; receipts written after the bump carry the new version stamp, and mixed-version receipt sets warn by design.

## If you change this

- Hits: version-sync control file list, `validate` minimum-version/gate-drift behavior for user projects stamped by older CLIs, and every doc header. Adding a new stamped surface without adding it to the selftest control recreates the drift this process exists to prevent.
- Does not hit: schema versions inside artifacts (`matrix 1.2`, `localization 1.2`) — artifact schema versioning is separate from CLI versioning and migrates via `lib/migrate.mjs`.

See: [../../CHANGELOG.md](../../CHANGELOG.md), [../../test/CONTEXT.md](../../test/CONTEXT.md).

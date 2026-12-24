---
status: verified
verified_at: 2026-12-25
verified_against: 859bfd4 (v3.11.0 tree)
---

# Process: publish-check (shell-only staging, never pushes)

Input: a port project and a staging directory intended for a public repo. Output: a pass/fail staging verdict proving the tree contains shell code and the user's own work — not commercial game assets, decrypted binaries, keys, or another project's leftovers.

## Movement

1. `publish-check` evaluates the staging tree against the plan in [`lib/publish-check.mjs:44`](../../lib/publish-check.mjs), wired by [`commands/publish-check.mjs:8`](../../commands/publish-check.mjs).
2. Asset-like payloads, key material, and undeclared binaries fail by name; the check is a staging gate, so failing costs a cleanup, not a takedown.
3. The verb never pushes, tags, or releases. Publishing remains a separate human decision with its own approval, exactly like merge/release in this repo's own workflow.
4. Template starters under `templates/publishing/` give the public repo its README/gitignore shape; the user supplies their legal game copy at import time, never via the repo.

Consumes: [../objects/port-contracts.md](../objects/port-contracts.md), staging tree. Produces: staging verdict receipt; no remote state changes, ever.

## If you change this

- Hits: false negatives here are legal exposure for users who trusted the gate; false positives block legitimate shell publication. Both directions need sabotage cases with representative trees. Widening what may ship is a policy change for the changelog, not a bugfix.
- Does not hit: private/bundled packaging modes — `bundled-standalone` for owned IP is a different distribution decision with different rules.

See: [../../references/publishing.md](../../references/publishing.md), [../objects/shells-and-templates.md](../objects/shells-and-templates.md).

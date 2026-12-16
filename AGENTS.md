# AGENTS.md — Portify Multi-Agent Conventions

This repository (`portify`) is a **zero-dependency Node.js 20+ ESM** AI Agent Skill and deterministic CLI pipeline for cross-platform game porting.

## Canonical Entry Point
- **Skill workflow & invariants:** Read [`SKILL.md`](./SKILL.md) first.
- **Technical specification:** [`SPEC.md`](./SPEC.md)
- **Modular playbooks (load on demand only):** `references/*.md`
- **CLI:** `node ./bin/portify.mjs <command>`

## Non-Negotiable Engineering Rules
1. **Zero external npm dependencies** in core CLI, libraries (`lib/*.mjs`), and tests (`test/*.test.mjs`).
2. **100% English** across all repository code, docs, schemas, and CLI messages.
3. **Never commit copyrighted game assets**, ROMs, ISOs, decrypted executables, or commercial game scripts.
4. **Never treat `skip`, `warn`, or `INCOMPLETE` as `PASSED`**, and **never** auto-grant `PLAYABLE_OK` without explicit `human_signoff`.
5. **Never hide regressions** in test allowlists — fix the root cause or update the test with a clear explanation.
6. **Always run before pushing:**
   ```bash
   npm test
   npm run selftest
   node scripts/replay-corpus.mjs
   ```

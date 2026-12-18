# REVERSE.md — Reverse-Engineering Workspace

> Mirror of `re-skill` REVERSE.md. Tracks what is proven vs ruled out. Never commit ROMs/ISOs/decrypted binaries.

## Target

- Game: <name>
- Source platform: <platform>
- Binary / image: <path or hash>
- Source identity (title_id / region / revision / hashes): <from port-plan.json source_identity>

## Progress Snapshot

Update via `portify re progress`; the authoritative numbers live in `recomp-progress.json`.

- Total functions: <n>
- Recompiled: <n>
- Verified: <n>
- Fallback (interpreter/stub): <n>
- Overlays: <list>

## Proven Results

- [ ] <confirmed memory map / function boundary>
- [ ] <verified runtime shim>

## Ruled-Out Hypotheses (dead ends)

Merge these with the `ruled-out list` in `HANDOFF.md`. Each entry names the hypothesis, the evidence, and the date.

- <hypothesis> — ruled out because <evidence>.

## Autonomy Loop

- `re_loop.sh`-style: run disassembly/xref tools, propose next target function, verify coverage delta, record dead ends.
- Tools: `tools/dis.py` (disassembler), `tools/xref.py` (cross-references) — from re-skill pattern.

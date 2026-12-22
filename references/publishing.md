# Playbook: Shell-only publication (v3.10.0)

Publishing a decoupled-shell port means publishing the shell, never
the game. A real source folder once mixed original English game
text, localization batches, screenshots, and derived assets into a
tree that looked publishable; pushing it as-is would have published
copyrighted material. This workflow exists so that shape is caught
by a gate, not by luck.

## Workflow

1. Stage a clean tree separate from the working source folder.
   Copy shell source only; strip original text (hashes + your
   translation may ship), screenshots, thumbnails, movie frames,
   extracted `img/`/`audio/`/`data/` trees, keystores, and `.env`.
2. Start `.gitignore` from `templates/publishing/gitignore.template`
   and `README.md` from `templates/publishing/README.template.md`.
   The README must say users supply their own legal copy, give a
   quickstart that works from a clean checkout (no phantom
   `gradlew`), and state honest status/limits.
3. Answer the `recipegame.json` question explicitly per path:
   direct import does not need it; the cooker path does, and the
   plan must declare `packaging.requires_cooker` either way.
4. Run the staging check and keep its receipt:

   ```bash
   portify publish-check --project ports/<game-id> --dir <staging-dir>
   ```

   Required checks: commercial assets, original localization text,
   screenshots/derived trees, secrets, `.gitignore`, README
   bring-your-own-copy statement, recipegame answer.
5. Only then create the repo / push / publish a release — as a
   separate human decision. `publish-check` is check/report only:
   it never pushes, creates a repo, or publishes for you.

## Rules

- Original game text never ships, including inside
  `localization.json` entries, `units.json`, batches, or
  `Translations.json` tables. Hash + translated text is the
  publishable shape.
- A debug-signed APK must be labeled debug-signed in the release
  notes; do not imply a release key exists.
- If the check fails, fix the staging tree, not the check.

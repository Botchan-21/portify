# HANDOFF — <Game Title> (<Source> -> <Target>)

> Keep this file concise (2 screens max). Update it at the end of every debugging or porting session so the next agent starts with zero repeated work.

## 1. Goal & Current Gate
- **Target:** `<target_platform>` (`<packaging.mode>`, `<selected_path>`)
- **Current Phase:** Phase `<N>` — `<milestone>`
- **Latest Verified Commit:** `<git-sha>`
- **Current Blocker:** `<exact file/symbol/crash address or None>`

## 2. Build & Boot Commands
```bash
# Build
<exact build command>

# Verify / Boot
node <portify-dir>/bin/portify.mjs verify --project . --lane headless
```

## 3. Proven Results (With Evidence)
- [x] `<fact>` — *Evidence:* `<log / receipt / commit>`

## 4. Ruled-Out List (DO NOT REPEAT THESE)
- `<hypothesis tried>` — *Why ruled out:* `<observed evidence>`

## 5. Open Problems & Proposed Next Steps
1. `<most direct next experiment>`
2. `<fallback if #1 fails>`

# jniLibs

Native libraries for the BYOR shell go here at build time.

- `arm64-v8a/lib<game>_runtime.so` — the clean runtime (built with this port).
- `arm64-v8a/lib<game>_code.so` — user-built recompiled game code, loaded via `dlopen`
  gated by `GAME_ABI_VERSION` + SHA-256 manifest check.

Never commit game code or recompiled `.so` files. All native libs must be 16 KB aligned:
`-Wl,-z,max-page-size=16384`.

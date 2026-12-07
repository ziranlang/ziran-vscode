# Ziran extension

VS Code support for the replacement Ziran compiler. App sources are TypeScript
and TSX; the compiler is C. Preview builds run `ziran build SOURCE --target web`
and appear in the extension's own sidebar. No legacy compiler or source language.

Source lives in `src/`: extension activation, CLI discovery, diagnostics,
sidebar preview and ZX inspection. The inspector delegates binary parsing to
`ziran inspect`; do not maintain a second image parser here.

Use `npm ci`, `npm test` and `npm run package` through managed desktop_run.
Generated VSIX output belongs in ignored `build/`. The identifier is
`ziranlang.ziran`. Record ordinary changes in `CHANGELOG.md` under Unreleased;
release only when requested. Keep unrelated open work documents intact.

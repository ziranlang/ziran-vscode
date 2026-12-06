# AGENTS.md — Zi Language for VS Code

Editor support for the new Zi runtime (the `tao` checkout, command `zi`,
manifests `ziran.toml`/`tao.toml`, `.zx` module images). Build, run and web
preview drive the `zi` CLI; the compiler's output stays the source of truth.
Published as the `ziran-language` extension (.vsix on GitHub Releases).
Version lives in `package.json` and is bumped with `./update_version.sh`.

## Layout map (question -> file)

| Question | File |
|---|---|
| Activation, commands, settings, completions? | `extension.cjs` |
| Manifest and CLI discovery? | `nearestManifest`, `workspaceManifests`, `ziCommand` in `extension.cjs` |
| Build diagnostics parsing? | `collectDiagnostics` in `extension.cjs` |
| Web preview server? | `serveDirectory`, `showPreview` in `extension.cjs` |
| `.zx` module image parsing and viewer? | `tao-module.cjs` |
| Icons? | `icons/` (`extension.png`, `zx.svg`) |
| Tests? | `tests/*.test.mjs` |

## Commands (from package.json)

```sh
npm ci                # install dependencies pinned by package-lock.json
npm test              # unit suite: node --test tests/*.test.mjs
npm run package       # vsce package
```

## Dependency pins

Runtime: `@iarna/toml`. Dev: `@vscode/vsce`. Engine: VS Code `^1.80.0`.
Exact versions are pinned by `package-lock.json`; install only with `npm ci`.

## Notes

- CLI discovery: `zi.command` setting; else a checkout's `build/zi`
  (`build/tao` in older trees) above the manifest or beside the workspace;
  else `~/.local/bin/zi`; else `PATH`.
- Release: GitHub Actions uploads a VSIX from every build; maintainers publish
  with the workflow's **Run workflow** button and **Publish GitHub Release**.
- Install locally: `code --install-extension ziran-language-*.vsix`.

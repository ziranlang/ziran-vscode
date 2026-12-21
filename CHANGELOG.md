# Changes

## Unreleased

- Preview JavaScript, JSX, Python and Java entries like TypeScript, Lua and C: the editor play button, explorer action and activation cover all eight source types.
- Show a program's standard output and error in a console pane under the preview and in the Ziran output channel, so console programs such as Hello World print visibly.

- Activate on a root `ziran.toml` in RSCode and select the declared `[app]` source for workspace previews without an open editor. Ignore Android service entries.
- Keep WebKit runtime error messages alongside stack frames in preview diagnostics.
- Leave optional script failures to the app when it supplies an error handler.

- Format diagnostic, preview and project helpers consistently; retain their existing behavior.

- License the extension under BSD-3-Clause.

- Open the app preview in RSCode without calling VS Code's sidebar reset commands.

- Shorten the hint in the empty preview.

- Send unsaved edits immediately, including the first keystroke and edits to
  imports. Keep the running preview visible while compiling, stream linked ZX
  images directly and show persistent edit errors in place.

- Show ZX module paths and C origins with collapsible root/dependency records,
  export slots and ZX value kinds. Remove interface source IDs and TypeScript
  signatures from the inspector. Preview details describe the app's actual
  frontend, including Lua/LÖVE, without TypeScript component guidance for Lua.

- Reuse the running preview when Play is pressed again, apply pending Lua edits
  sooner and get the module list directly from the web build. Refresh Preview
  still starts a new session.

- Inspect ZX sections, module records, export slots, compiled functions and
  resource payloads. Jump to their offsets in a paged hex editor with ASCII,
  byte replacement, undo, redo and save. Refresh inspection and SHA-256 from
  the edited bytes, including unsaved changes.

- Update the running preview as you edit, including unsaved sources and imports.
  Reload single-file Lua callbacks inside the game and send compiled ZX updates
  to the existing webview for linked apps. Show errors in place and retry on edit.

- Show the opened ZX file and compiler entry slots.

- Show the preview entry's actual root module and exports, with guidance
  for selecting an app entry or exporting a UI. Keep main, canvas and initializer
  apps previewable without a default UI export.

- Verify LÖVE preview rendering in the private extension host, including the
  default font and visible text, instead of accepting build artifacts alone.

- Discover `~/emsdk/upstream/emscripten/emcc` through the web builder when the
  editor PATH lacks Emscripten, while honoring `ziran.emcc` and `EMCC`. Report
  web build errors without the redundant `ziran: node failed` message.

- Preview executable ZX entries such as LÖVE game loops without requiring a
  default UI export, and allow their WebAssembly providers in the webview.

- Configure Emscripten with `ziran.emcc` so native web previews work when the
  editor process cannot find `emcc` on its PATH. Changing it rebuilds the preview.

- Resolve the previewed, built and run app from the whole project: `ziran.toml` `[package] entry` and named `[entries]` across TypeScript/TSX and Lua projects, with a picker when several entries exist. Preview no longer requires `app.tsx` or any open editor.

- Accept `.lua` and `.c` entries in Preview, Build, Run Native, the editor and explorer menus, and rebuild watchers (including imported module headers and `ziran.toml`). `.c` sources pass through to the compiler, which does not compile C99 yet and reports that instead of building.

- Drop the legacy `.zi` and `.zir` source suffixes; Ziran app entries are TypeScript/TSX and Lua sources compiled to `.zx` (C99 sources await compiler support), and `.zx` stays the built image the preview and the module viewer read.

- Match the sidebar preview to the compiler's current published web layout (`index.html`, `index.js`, `index-web.zx` stems), which the old `app.zx` expectation no longer loaded.

- Publish the app's dedicated `assets` directory to previews as `ziran-assets-base`, granting read-only webview access to that directory only.

- Activate on any workspace containing `ziran.toml`, TSX sources, or Lua/C files; the welcome text now describes every Ziran frontend.

- Move restored Ziran previews to the right sidebar before rendering, including layouts cached with the old left sidebar container.

- Support optional text-file import and export in app previews through editor file dialogs, including cancellation on rebuild and bounded UTF-8 reads.

- Save edited files, including imported components and stylesheets, before Play, Refresh, Build and Run Native. Cancel the build when saving fails.

- Show failed preview script loads in the sidebar and Ziran output instead of leaving an empty preview.

- Show the right sidebar and its build progress immediately on Play, including the first build.

- Remove the editor's default webview padding so app layouts and dialogs use the full preview viewport.

- Remember the selected preview app per workspace and rebuild it when the editor restores the view.

- Rebuild previews when imported sources and assets change on disk, including edits made by subtasks outside the editor.

- Reveal the completed preview or build error after restoring a saved view location, even when VS Code disposes the loading view.
- Restore Ziran's preview to the right sidebar on Play even when a saved layout moved it to the left or another container.
- Open app previews in the right Secondary Sidebar (VS Code 1.106+).
- Keep editor focus on save, report runtime errors, and reject modules with no UI entry instead of showing an empty preview.
- Rename the extension to Ziran and remove obsolete language/manifest metadata.
- Run TSX apps directly in a dedicated sidebar with save-to-rebuild and compiler diagnostics.
- Use the C compiler for source builds and current ZX module inspection.
- Remove the legacy CLI, manifest completion and TAO1/AO01 parser.

## 0.1.0

- Refocus the extension on the new Zi runtime. The `zi` command (named `tao`
  in older trees) builds `ziran.toml` (or `tao.toml`) projects; **Zi: Build**
  reports compiler `path:line` errors in Problems, **Zi: Run** opens the native
  window from a terminal, and **Zi: Web Preview** builds and serves the
  zi2web output in a browser.
- New Zi Module editor for `.zx` images: reads the module prefix of app and
  library images and lists id, kind, version, sha256, imports and exports.
- Import completions suggest the module ids declared by the project manifest.
- Removed the old Ziran compiler surfaces: `.zi` grammar and snippets, the
  `.zir` viewer, `ziran check` diagnostics, `ziran api` symbols, run-pane
  targets, C/Go conversion and native inspectors, the Kryon preview, the TS
  bindings plugin, and the Wine/adb/wasm runners.

## 0.7.1

- Run portable programs as `.zx` files and show the portable file icon for `.zx`.
- Keep `.zi` for source files and `.zir` for checked intermediate modules.

## 0.7.0

- Complete the procedures, types, constants, and globals a file's program declares, with their signatures, as reported by `ziran api`.
- Show a declaration and the comment above it when hovering a name.
- Go to Definition opens the declaration of a procedure, type, constant, or global, not only of an imported module.

## 0.6.3

- Show Python, from `ziran build --target=py`, as a tab in the Run pane's generated code, with highlighting and a checkbox in `ziran.previewTargets`.

## 0.6.2

- Show the Ziran logo as the file icon for `.zi` sources, with blue and brown variants for checked `.zir` modules and `.zib` bundles, and as the extension icon.

## 0.6.1

- Show Plan 9 C as 9c, right after C++, in the generated code tabs.
- The Run pane follows the focused `.zi` file: switching files shows and runs the new one.

## 0.6.0

- Show generated code and the checked `.zir` directly under the program output in the Run pane, like the Kryon preview, instead of in a separate tab.
- Highlight C, C++, Go, Rust, Plan 9 C, and inspected `.zir` in the Run pane.

## 0.5.3

- Show a run's output in a Run pane beside the source, like the Kryon preview, and rerun it on save.

## 0.5.2

- Fix the extension failing to start in 0.5.0 and 0.5.1, which left Run, the generated code preview, checking, and import completion unavailable.

## 0.5.1

- Run any `.zi` file with a `main` procedure from the ▶ button in the editor title bar or the **▶ Run** link above `main`. Output appears in a Ziran terminal.

## 0.5.0

- Check `.zi` files on open and save, with errors in the Problems panel.
- Work with a single `.zi` file: imports resolve from its folder and Ziran's standard modules, without a Kryon project.
- Preview the C, C++, Go, Rust, and Plan 9 C generated for a file with **Ziran: Preview Generated Code**, and choose which targets it shows.
- Show the Kryon preview button only in projects with a `kryon.toml`.
- Use one `ziran.command` setting for checking, previews, and `.zir` browsing.

## 0.4.1

- Highlight `//` and `/* */` comments correctly, including apostrophes in comments.
- Use Ziran's comment syntax when toggling comments in the editor.

## 0.4.0

- Open `.zir` files as readable, searchable modules with an outline and hex view.
- Show rendered terminal frames in a canvas window beside source files.

## 0.3.1

- Show a Run Kryon button in the status bar and above Ziran source in Kryon projects.

## 0.3.0

- Preview Kryon projects beside Ziran source in VS Code.
- Reload the preview when project source or configuration changes.
- Inspect the generated C and checked `.zir` modules for the current preview.

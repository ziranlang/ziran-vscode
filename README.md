# Ziran for VS Code

Open any Ziran app and run **Ziran: Preview App** — from a Lua, C or TypeScript/TSX
source, from the explorer (including `ziran.toml`), or from the
command palette, which also works with no editor open. The app runs in the
Ziran view in the right (Secondary) Sidebar. Projects declare their entries
in `ziran.toml` (`[package] entry` or named `[entries]`); projects and
manifest-free workspaces with several entries ask which app to run. The
selected app is saved per workspace and rebuilt when the preview is restored
after reopening the editor.

Play and **Ziran: Refresh Preview** read unsaved changes to existing source
files and stylesheets. Keep typing in the editor to update the running app.
Edits go straight to the running preview, including the first change before
VS Code marks a buffer dirty. The preview also watches imported modules and
changes written by other tools.
Play on the current entry shows the running app and applies pending edits.
Refresh starts the app over. Both use the current checkout's compiler, which
returns the preview's entry and imports during the build. Save untitled files
first so the compiler can resolve imports.

For a single Lua entry such as Voyki's `main.lua`, the preview compiles
edits inside the running game. It replaces LÖVE callbacks between frames,
keeps globals and matching mutable callback locals, and runs `love.load`
again when its code or captured settings change. Top-level code runs on
each edit. An error can leave side effects in game objects or native resources.
Use **Refresh Preview** to start over.

TypeScript, TSX, linked Lua imports, custom game loops and changes to other
files stream a new ZX image into the same webview. Matching scalar signals
can keep their values. Replacing a canvas app's image restarts its game loop.
Changes to the project's web providers or configuration rebuild the web host.
Errors appear in the preview and Ziran output. Compiler diagnostics also appear
in Problems, and correcting the source updates the preview again.

**Ziran: Build** writes the source's ZX module. **Ziran: Run Native** runs it
in the native host from a terminal. These two commands save edited files first.
A failed save cancels the build. Sources run directly without a manifest.
Opening a `.zx` image shows its actual module path, exports, functions,
entry points, services, size and hash using the compiler's own inspector.
ZX modules are language agnostic. C implementations and C host bindings are
identified separately from the app's frontend. Interface declaration filenames
and TypeScript signatures are never presented as module implementations.

The ZX editor uses `ziran inspect - --details` from the current Ziran checkout.
**Overview** lists section sizes and resource payloads. **Modules & exports**
groups the root and dependencies by their `.zx` identities and shows each
initializer, export slot, ZX value kind and C host binding. **Functions**
lists compiled functions with separate ZX argument and result columns,
including initializers and instruction counts.
Click a hex offset to locate the record in **Hex editor**.

Select a byte or ASCII character and type two hex digits to replace the byte.
Use the arrow keys, Page Up/Down, Home/End or enter a hexadecimal offset to
navigate. Changes update the SHA-256 and compiler report before saving. If an
edit makes the image invalid, the hex editor stays open with the diagnostic.
Use VS Code's Undo, Redo, Revert File, Save and Save As commands. Save As keeps
the original intact. The editor replaces bytes in place without changing the
image length.

Lua apps preview through the same web pipeline as TypeScript. LÖVE games
run their game loop and draw into the browser canvas; they do not need a
default UI export. ZX instructions execute in the browser runtime, and C
natives compile to WebAssembly with browser platform bindings. The app's
locked module packages must include those bindings. If the compiler reports
a missing web provider, update the app's package lock with `ziran update`
after that module publishes web support.

`.c` entries compile through Ziran's portable C99 frontend into ZX. Host
capabilities use explicit bindings. Unsupported C constructs appear in the
preview and Problems as compiler diagnostics.

TypeScript and TSX keep VS Code's built-in languages. This extension adds
Ziran builds, app previews and ZX inspection; it does not register a Ziran
source language.

Set `ziran.command` to the replacement checkout's `ziran` command when it
cannot be found above the source or workspace. ZX/native compilation needs a
C compiler, Make, Python 3 and `ar`. Preview packaging also needs Node 22.18+ and the
checkout's `npm ci`; web previews backed by native modules need the checkout's
Emscripten (`emcc`). Set `ziran.emcc` to its executable path when VS Code's
extension host does not have it on `PATH`; this supplies `EMCC` to preview and
build commands without changing the editor's process environment. When empty,
the web builder uses the inherited `EMCC`, then `emcc` from `PATH`, then
`~/emsdk/upstream/emscripten/emcc`. An explicit setting or `EMCC` must work;
it is never replaced by automatic discovery. Generated preview files live under
the extension's storage in `build/`. The app loads directly in the sidebar webview; no local
server is started.

Apps that import Ziran's optional `files/text` module use the editor's Open
and Save dialogs in previews. Reads are bounded and reject malformed UTF-8;
saves report success after writing and closing the selected local file.
Rebuilding or closing the preview abandons pending results. Cancellation
cannot undo a write that has already begun. The editor API supplies its own
cancellation labels and does not expose MIME filters. Nonlocal file URI
schemes fail explicitly. See the
[VS Code dialog API](https://code.visualstudio.com/api/references/vscode-api#window.showSaveDialog).

Previews of apps with a dedicated `assets` directory publish that directory's
location to the page as `ziran-assets-base`, with read-only webview access
for that directory only.

Requires VS Code 1.106 or newer.

Development: `npm ci`, `npm test` and `npm run package` build the extension.
`npm run test:host` runs the extension-host suite in a private VS Code window;
set `ZIRAN_TEST_ENTRY`, `ZIRAN_TEST_MODE`, `ZIRAN_TEST_COMPILER` and
`ZIRAN_TEST_WORKSPACE` to select the scenario; set `ZIRAN_TEST_EMCC` to the
Emscripten executable to exercise the same setting used by installed extensions.
The `manifest-preview` mode opens a workspace with no editor and checks that
the declared app reaches runtime readiness on both Preview and Refresh.
The `love-preview` mode expects a Love entry drawing dark text on white (such
as Voyki): it checks pixels read from the actual webview WebGL frame. The
private display uses explicit software WebGL, and never changes the owner
window or its graphics settings. The extension identifier is
`ziranlang.ziran`. Ordinary changes are recorded under Unreleased.

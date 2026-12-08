# Ziran for VS Code

Open `app.tsx` and click the ▶ button, or run **Ziran: Preview App**. The app
runs in the Ziran view in the right (Secondary) Sidebar. Its TypeScript/TSX
compiles through the Ziran C compiler to ZX; the browser host displays that same
module. Changes to its sources, stylesheets and imported resources rebuild the
selected app without taking focus from your editor, including changes written
by subtasks and other tools. Build and runtime errors appear in the preview and Ziran
output; compiler diagnostics also appear in Problems. The selected app is saved per
workspace and rebuilt when the preview is restored after reopening the editor.
Play, Refresh, Build and Run Native save edited text files first, including imported
components and stylesheets. Untitled documents stay unsaved; save an untitled app
before running it. A failed save cancels the build.

**Ziran: Build** writes the source's ZX module. **Ziran: Run Native** runs it in
the native host from a terminal. Sources run directly without a manifest.
Opening a `.zx` image shows its modules, typed exports, functions, entry points,
services, size and hash, using the compiler's own inspector.

TypeScript and TSX keep VS Code's built-in languages. This extension adds Ziran
builds, app previews and ZX inspection; it does not register a Ziran source
language.

Set `ziran.command` to the replacement checkout's `ziran` command when it cannot
be found above the source or workspace. ZX/native compilation needs a C compiler
and Make. Preview packaging also needs Node 22.18+ and the checkout's `npm ci`.
Generated preview files live under the extension's storage in `build/`. The app
loads directly in the sidebar webview; no local server is started.

Apps that import Ziran's optional `files/text` module use the editor's Open and
Save dialogs in previews. Reads are bounded and reject malformed UTF-8; saves
report success after writing and closing the selected local file. Rebuilding or
closing the preview abandons pending results. Cancellation cannot undo a write
that has already begun. The editor API supplies its own cancellation labels and
does not expose MIME filters. Nonlocal file URI schemes fail explicitly. See
the [VS Code dialog API](https://code.visualstudio.com/api/references/vscode-api#window.showSaveDialog).

Requires VS Code 1.106 or newer.

Development: `npm ci`, `npm test`, `npm run package`. The extension identifier
is `ziranlang.ziran`. Ordinary changes are recorded under Unreleased.

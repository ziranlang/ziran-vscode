const { escapeHtml } = require("./diagnostics");

// Use the compiler's root index, never the first dependency in the image.
function entryDetails(info, source) {
  const root = Number.isInteger(info.root) ? info.modules[info.root] : null;
  const exports = root
    ? root.exports.map((value) => `${value.name}: ${value.type}`).join("\n") || "(none)"
    : "Unavailable: rebuild the Ziran compiler to include the root module index.";
  const mode =
    info.view >= 0
      ? "Default UI entry detected."
      : info.entry >= 0
        ? "main() entry detected; it runs in the browser preview."
        : "Module initializers run in the browser preview; they may create their own canvas or event loop.";
  const guidance =
    info.view >= 0
      ? ""
      : "No default UI entry was detected. If you expected a component preview, select the app entry declared in ziran.toml, or export default <YourComponent /> or a zero-argument function returning a UI element. A library's named exports alone do not select a UI. Canvas and initializer apps do not need a default UI export.";
  const text = `Preview entry: ${source}\nRoot module: ${root?.id || "unknown"}\nExports:\n${exports}\n${mode}${guidance ? "\n" + guidance : ""}`;
  const html =
    info.view >= 0
      ? ""
      : `<details style="position:fixed;bottom:0;right:0;z-index:2147483647;max-width:36em;max-height:50vh;overflow:auto;padding:6px;background:var(--vscode-editor-background);color:var(--vscode-foreground);font:12px var(--vscode-font-family)"><summary>Preview entry details</summary><pre style="white-space:pre-wrap">${escapeHtml(text)}</pre></details>`;
  return { text, html };
}

module.exports = { entryDetails };

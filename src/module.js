const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");
const vscode = require("vscode");
const { compilerFor, runCompiler } = require("./cli");
const { escapeHtml } = require("./diagnostics");

function moduleHtml(info) {
  const root = Number.isInteger(info.root) ? info.modules[info.root] : null;
  const modules = info.modules
    .map((module, index) => {
      const rows = module.exports
        .map(
          (value) => `
      <tr><td>${escapeHtml(value.name)}</td><td><code>${escapeHtml(value.type)}</code></td></tr>`
        )
        .join("");
      return `<section>
      <h2>${index === info.root ? "Root module" : "Compiled module"} #${index}</h2>
      <p>Module ID <code>${escapeHtml(module.id)}</code></p>
      ${rows ? `<table><thead><tr><th>Export</th><th>Type</th></tr></thead><tbody>${rows}</tbody></table>` : "<p>No exports</p>"}
    </section>`;
    })
    .join("");
  const slot = (index) =>
    index < 0 ? `none (${escapeHtml(index)})` : `slot ${escapeHtml(index)}`;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    body{font-family:var(--vscode-font-family);color:var(--vscode-editor-foreground);padding:12px;overflow-wrap:anywhere}
    table{border-collapse:collapse}th,td{border:1px solid var(--vscode-panel-border);padding:4px 8px;text-align:left}
    code{white-space:pre-wrap}section{margin-top:24px}
  </style></head><body>
    <h1>${escapeHtml(info.file || "ZX image")}</h1>
    <p>Compiled ZX image · ${info.size} bytes · ${info.functions} functions</p>
    <p>Root module ${root ? `#${info.root} · <code>${escapeHtml(root.id)}</code>` : "unavailable"}</p>
    <p>Program entry ${slot(info.entry)} · UI entry ${slot(info.view)}</p>
    <p>Module IDs can retain the original source filenames. An ID alone does not mean the image contains that source file.</p>
    <p>Services · ${info.services.map(escapeHtml).join(", ") || "none"}</p>
    <p>SHA-256 <code>${escapeHtml(info.sha256)}</code></p>
    ${modules}</body></html>`;
}

function registerModuleViewer(context) {
  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(
      "ziran.moduleViewer",
      {
        openCustomDocument(uri) {
          return { uri, dispose() {} };
        },
        async resolveCustomEditor(document, panel) {
          panel.webview.options = { enableScripts: false };
          try {
            const file = document.uri.fsPath;
            const result = await runCompiler(
              compilerFor(file),
              ["inspect", file],
              path.dirname(file)
            );
            if (result.code !== 0) {
              throw Error(result.stderr.trim());
            }
            const bytes = await fs.readFile(file);
            panel.webview.html = moduleHtml({
              ...JSON.parse(result.stdout),
              file: path.basename(file),
              size: bytes.length,
              sha256: createHash("sha256").update(bytes).digest("hex")
            });
          } catch (error) {
            panel.webview.html = `<!doctype html><p>${escapeHtml(error.message)}</p>`;
          }
        }
      },
      { supportsMultipleEditorsPerDocument: false }
    )
  );
}

module.exports = { moduleHtml, registerModuleViewer };

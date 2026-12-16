const path = require("node:path");
const vscode = require("vscode");

function collectDiagnostics(output, directory, collection) {
  const files = new Map();
  for (const raw of output.split("\n")) {
    const match = /^(.+?):(\d+):(\d+):\s*(.+)$/.exec(raw.trim());
    if (!match) {
      continue;
    }
    const file = path.resolve(directory, match[1]),
      line = Math.max(0, Number(match[2]) - 1),
      column = Math.max(0, Number(match[3]) - 1);
    const diagnostic = new vscode.Diagnostic(
      new vscode.Range(line, column, line, column + 1),
      match[4],
      vscode.DiagnosticSeverity.Error
    );
    diagnostic.source = "Ziran";
    if (!files.has(file)) {
      files.set(file, []);
    }
    files.get(file).push(diagnostic);
  }
  collection.clear();
  for (const [file, list] of files) {
    collection.set(vscode.Uri.file(file), list);
  }
  return files.size;
}

function escapeHtml(value) {
  return String(value).replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]
  );
}

module.exports = { collectDiagnostics, escapeHtml };

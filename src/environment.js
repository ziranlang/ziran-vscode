const vscode = require("vscode");

function compilerEnvironment(cwd) {
  const compiler = vscode.workspace
    .getConfiguration("ziran", vscode.Uri.file(cwd))
    .get("emcc", "");
  return compiler ? { ...process.env, EMCC: compiler } : { ...process.env };
}

module.exports = { compilerEnvironment };

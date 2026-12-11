const path = require("node:path");
const vscode = require("vscode");
const { compilerFor, sourceFor, runCompiler, quote } = require("./cli");
const { collectDiagnostics } = require("./diagnostics");
const { Preview } = require("./preview");
const { registerModuleViewer } = require("./module");

function activate(context) {
  const channel = vscode.window.createOutputChannel("Ziran");
  const diagnostics = vscode.languages.createDiagnosticCollection("ziran");
  const preview = new Preview(context, channel, diagnostics);
  context.subscriptions.push(channel, diagnostics, preview);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider("ziran.preview", preview, {
      webviewOptions: { retainContextWhenHidden: true }
    })
  );
  registerModuleViewer(context);
  const register = (name, action) =>
    context.subscriptions.push(
      vscode.commands.registerCommand(name, async (uri) => {
        try {
          await action(uri);
        } catch (error) {
          await vscode.window.showErrorMessage(error.message);
        }
      })
    );
  register("ziran.preview", async (uri) => {
    const source = await sourceFor(uri, { save: false });
    if (source) {
      await preview.open(source);
    }
  });
  register("ziran.refreshPreview", async () => {
    const source = await sourceFor(
      preview.source ? vscode.Uri.file(preview.source) : undefined,
      { save: false }
    );
    if (source) {
      await preview.open(source, { refresh: true });
    }
  });
  register("ziran.build", async (uri) => {
    const source = await sourceFor(uri);
    if (!source) {
      return;
    }
    const command = compilerFor(source);
    channel.appendLine(`$ ${command} build ${source}`);
    const result = await runCompiler(command, ["build", source], path.dirname(source));
    channel.append(result.stdout);
    channel.append(result.stderr);
    collectDiagnostics(result.stderr, path.dirname(source), diagnostics);
    if (result.code) {
      throw Error("Ziran build failed. See Problems and the Ziran output channel.");
    }
    await vscode.window.showInformationMessage("Ziran build finished.");
  });
  register("ziran.run", async (uri) => {
    const source = await sourceFor(uri);
    if (!source) {
      return;
    }
    const terminal = vscode.window.createTerminal({
      name: "Ziran",
      cwd: path.dirname(source)
    });
    terminal.show();
    terminal.sendText(`${quote(compilerFor(source))} run ${quote(source)}`);
  });
  context.subscriptions.push(
    vscode.workspace.onDidSaveTextDocument((document) => preview.changed(document.uri))
  );
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (
        (event.affectsConfiguration("ziran.command") ||
          event.affectsConfiguration("ziran.emcc")) &&
        preview.source
      ) {
        void preview
          .open(preview.source, { focus: false })
          .catch((error) => channel.appendLine(error.message));
      }
    })
  );
}

function deactivate() {}

module.exports = { activate, deactivate };

const path = require("node:path");
const { createHash } = require("node:crypto");
const vscode = require("vscode");
const { compilerFor, runCompiler } = require("./cli");
const { editorHtml, moduleHtml } = require("./module-view");

const PAGE_SIZE = 256;

class ModuleDocument {
  constructor(uri, saved, bytes, changes) {
    this.uri = uri;
    this.saved = saved;
    this.bytes = bytes;
    this.changes = changes;
    this.page = 0;
    this.revision = 0;
  }

  dispose() {
    clearTimeout(this.timer);
    this.webview = undefined;
  }

  send(message) {
    this.webview?.postMessage(message);
  }

  showPage(offset) {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= this.bytes.length) {
      return;
    }
    this.page = offset - (offset % PAGE_SIZE);
    const end = this.page + PAGE_SIZE;
    this.send({
      type: "page",
      start: this.page,
      bytes: Array.from(this.bytes.subarray(this.page, end)),
      saved: Array.from(this.saved.subarray(this.page, end))
    });
  }

  refresh(delay = 0) {
    const revision = ++this.revision;
    clearTimeout(this.timer);
    this.send({ type: "inspecting", size: this.bytes.length });
    this.timer = setTimeout(async () => {
      const file = this.uri.fsPath;
      // The digest and compiler must describe the same revision, including edits.
      const input = Buffer.from(this.bytes);
      const sha256 = createHash("sha256").update(input).digest("hex");
      let html, error;
      try {
        const result = await runCompiler(
          compilerFor(file),
          ["inspect", "-", "--details"],
          path.dirname(file),
          { input }
        );
        if (result.code) {
          throw Error(result.stderr.trim() || "Cannot inspect the ZX image.");
        }
        if (revision !== this.revision || !this.webview) {
          return;
        }
        html = moduleHtml(
          JSON.parse(result.stdout),
          vscode.workspace.asRelativePath(this.uri)
        );
      } catch (failure) {
        error = failure.message;
      }
      if (revision === this.revision) {
        this.send({ type: "inspection", html, error, sha256 });
      }
    }, delay);
  }

  edit(offset, value) {
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset >= this.bytes.length ||
      !Number.isInteger(value) ||
      value < 0 ||
      value > 255
    ) {
      return;
    }
    const previous = this.bytes[offset];
    if (value === previous) {
      return;
    }
    const apply = (byte) => {
      this.bytes[offset] = byte;
      this.send({ type: "byte", offset, value: byte });
      this.refresh(300);
    };
    apply(value);
    this.changes.fire({
      document: this,
      label: `Edit byte at 0x${offset.toString(16).toUpperCase()}`,
      undo: () => apply(previous),
      redo: () => apply(value)
    });
  }

  async save(destination, token) {
    const snapshot = Buffer.from(this.bytes);
    const original = destination.toString() === this.uri.toString();
    if (original && !this.saved.equals(await vscode.workspace.fs.readFile(this.uri))) {
      throw Error(
        "The ZX file changed on disk. Use Save As to keep your edits or revert to reload it."
      );
    }
    if (token.isCancellationRequested) {
      throw new vscode.CancellationError();
    }
    await vscode.workspace.fs.writeFile(destination, snapshot);
    if (original) {
      this.saved = snapshot;
      this.showPage(this.page);
    }
  }

  async revert() {
    this.saved = Buffer.from(await vscode.workspace.fs.readFile(this.uri));
    this.bytes = Buffer.from(this.saved);
    this.refresh();
    this.showPage(this.page < this.bytes.length ? this.page : 0);
  }
}

function registerModuleViewer(context) {
  const changes = new vscode.EventEmitter();
  const provider = {
    onDidChangeCustomDocument: changes.event,
    async openCustomDocument(uri, { backupId }) {
      const saved = Buffer.from(await vscode.workspace.fs.readFile(uri));
      const bytes = backupId
        ? await vscode.workspace.fs.readFile(vscode.Uri.parse(backupId))
        : saved;
      return new ModuleDocument(uri, saved, Buffer.from(bytes), changes);
    },
    resolveCustomEditor(document, panel) {
      const { webview } = panel;
      const root = vscode.Uri.joinPath(context.extensionUri, "src");
      document.webview = webview;
      webview.options = { enableScripts: true, localResourceRoots: [root] };
      const listener = webview.onDidReceiveMessage((message) => {
        switch (message?.type) {
          case "ready":
            document.refresh();
            document.showPage(
              message.offset < document.bytes.length ? message.offset : 0
            );
            break;
          case "page":
            document.showPage(message.offset);
            break;
          case "edit":
            document.edit(message.offset, message.value);
            break;
        }
      });
      panel.onDidDispose(() => {
        listener.dispose();
        if (document.webview === webview) {
          document.webview = undefined;
        }
      });
      webview.html = editorHtml(
        webview,
        root,
        vscode.workspace.asRelativePath(document.uri),
        PAGE_SIZE
      );
    },
    saveCustomDocument: (document, token) => document.save(document.uri, token),
    saveCustomDocumentAs: (document, destination, token) =>
      document.save(destination, token),
    revertCustomDocument: (document) => document.revert(),
    async backupCustomDocument(document, { destination }, token) {
      await document.save(destination, token);
      return {
        id: destination.toString(),
        delete: () => vscode.workspace.fs.delete(destination)
      };
    }
  };
  context.subscriptions.push(
    changes,
    vscode.window.registerCustomEditorProvider("ziran.moduleViewer", provider, {
      supportsMultipleEditorsPerDocument: false,
      webviewOptions: { enableFindWidget: true }
    })
  );
}

module.exports = { moduleHtml, registerModuleViewer };

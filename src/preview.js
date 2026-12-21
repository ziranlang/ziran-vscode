const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash, randomBytes } = require("node:crypto");
const vscode = require("vscode");
const { compilerFor, runCompiler } = require("./cli");
const { collectDiagnostics, escapeHtml } = require("./diagnostics");
const { FileDialogs } = require("./files/host");
const { filePicker } = require("./files/webview");
const { livePreview } = require("./live");
const { consolePane } = require("./console");
const { assetsDirectoryFor, manifestRootFor } = require("./project");
const { entryDetails } = require("./entry-details");
const REBUILD_PATTERN =
  /\.(tsx?|lua|c|h|css|txt|png|webp|svg|jpg|jpeg|gif|wav|ogg|mp3|toml|json|lock|zx)$/;
const OVERLAY_PATTERN = /\.(tsx?|lua|c|h|css|txt)$/;

class Preview {
  constructor(context, channel, diagnostics) {
    this.context = context;
    this.channel = channel;
    this.diagnostics = diagnostics;
    this.watchers = new Map();
    this.files = new FileDialogs();
    this.disposed = false;
    this.pending = null;
    this.running = null;
    this.root = null;
    this.assets = null;
    this.view = null;
    this.source = context.workspaceState.get("preview.source", null);
    this.error = null;
    this.loading = false;
    this.relocating = false;
    this.restored = false;
    this.revision = 0;
    this.edit = 0;
    this.changes = new Set();
    this.overlaid = new Set();
    this.edited = new Set();
    this.session = null;
    this.ready = false;
    this.updating = false;
  }
  async resolveWebviewView(view) {
    this.view = view;
    this.context.subscriptions.push(
      view.onDidDispose(() => {
        if (this.view === view) {
          this.files.dispose();
          this.view = null;
          this.session = null;
          this.root = null;
          this.ready = false;
        }
      })
    );
    this.context.subscriptions.push(
      view.webview.onDidReceiveMessage((message) => {
        if (this.view !== view) {
          return;
        }
        this.files.receive(message);
        if (!this.session || message?.session !== this.session) {
          return;
        }
        if (message.type === "preview-output") {
          this.channel.appendLine(message.text);
        } else if (message.type === "preview-ready") {
          this.ready = true;
          void this.reload();
        } else if (message.type === "preview-result" && message.id === this.sent?.id) {
          if (message.code === "ZIRAN_HOST_CHANGED") {
            this.channel.appendLine(
              "Web providers changed. Rebuilding the preview host."
            );
            void this.open(this.source, { focus: false }).catch((error) =>
              this.channel.appendLine(error.message)
            );
          } else if (message.error) {
            this.luaText = undefined;
            this.reloadError(message.error);
          } else {
            this.diagnostics.clear();
            this.channel.appendLine(
              `Updated ${path.basename(this.source)} in ${Date.now() - this.sent.start} ms`
            );
          }
        } else if (
          message.type === "runtime-error" &&
          typeof message.message === "string"
        ) {
          this.channel.appendLine(`Preview runtime error: ${message.message}`);
          if (!this.ready) {
            // A failed initial module has no live runtime to accept the next edit.
            this.error = message.message;
            this.root = null;
            void this.reload();
          }
        }
      })
    );
    // A restored view can open without Play. Migrate its saved location too.
    if (!this.restored && !this.relocating) {
      await this.restoreLocation();
    }
    if (this.source && !this.root && !this.error && !this.running && !this.relocating) {
      await this.open(this.source, { focus: false });
    } else {
      await this.render();
    }
  }
  async render() {
    if (!this.view || this.relocating || this.loading) {
      return;
    }
    const view = this.view,
      webview = view.webview,
      nonce = randomBytes(16).toString("hex");
    view.description = this.source ? path.basename(this.source) : "";
    webview.options = {
      enableScripts: true,
      localResourceRoots: this.root
        ? [
            vscode.Uri.file(this.root),
            ...(this.assets ? [vscode.Uri.file(this.assets)] : [])
          ]
        : []
    };
    if (this.error || !this.root) {
      this.files.dispose();
      webview.html = `<!doctype html><html><body style="color:var(--vscode-foreground);font-family:var(--vscode-font-family);white-space:pre-wrap"><p>${escapeHtml(this.error || "Run Ziran: Preview App to preview your app.")}</p></body></html>`;
      return;
    }
    const base = webview.asWebviewUri(vscode.Uri.file(this.root + path.sep)).toString();
    const csp = webview.cspSource;
    const policy = `default-src 'none'; img-src ${csp} data: blob:; script-src ${csp} 'nonce-${nonce}' 'wasm-unsafe-eval'; style-src ${csp} 'unsafe-inline'; connect-src ${csp} https: http:; font-src ${csp} data:`;
    const root = this.root,
      revision = this.revision;
    const assets = this.assets
      ? webview.asWebviewUri(vscode.Uri.file(this.assets + path.sep)).toString()
      : null;
    let html = await fs.readFile(path.join(root, "index.html"), "utf8");
    // VS Code's webview stylesheet adds body padding. App viewport measurements
    // must describe the space the app can actually use, as in its browser host.
    html = html
      .replace(
        /<html\b[^>]*>/i,
        (tag) =>
          `${tag}<base href="${escapeHtml(base)}"><meta http-equiv="Content-Security-Policy" content="${escapeHtml(policy)}"><style nonce="${nonce}">html,body{margin:0;padding:0}</style>${assets ? `<meta name="ziran-assets-base" content="${escapeHtml(assets)}">` : ""}` +
          // Capture program output before any app script runs.
          `<script nonce="${nonce}">window.ziranEditor=acquireVsCodeApi();(${consolePane.toString()})(window.ziranEditor,'${nonce}');</script>`
      )
      .replace(/<script\b/g, `<script nonce="${nonce}"`)
      .replace(
        /src="\.\/([A-Za-z0-9][A-Za-z0-9._-]*\.js)"/g,
        (match, name) => `src="${escapeHtml(base + name + "?revision=" + revision)}"`
      );
    const report = `<script nonce="${nonce}">
      const editor=window.ziranEditor;
      (${filePicker.toString()})(editor,'${nonce}');
      (${livePreview.toString()})(editor,'${nonce}');
    </script>`;
    html = html.replace(
      /<body\b[^>]*>/i,
      (tag) => tag + report + (this.entryInfo?.html || "")
    );
    if (
      this.view === view &&
      this.root === root &&
      this.revision === revision &&
      !this.loading &&
      !this.error &&
      !this.disposed &&
      !this.relocating
    ) {
      this.session = nonce;
      this.ready = false;
      this.files.reset(webview, nonce);
      webview.html = html;
    }
  }
  async open(source, { focus = true, refresh = false } = {}) {
    if (this.disposed) {
      return;
    }
    if (focus) {
      // Wait for the current build before VS Code disposes and restores the view.
      await this.running;
      if (this.disposed) {
        return;
      }
      if (!refresh && this.source === source && this.view && this.root && !this.error) {
        // Keep the current game and flush pending edits.
        clearTimeout(this.timer);
        this.timer = null;
        await this.reload();
        if (!this.view?.visible) {
          await vscode.commands.executeCommand("ziran.preview.focus");
        }
        return;
      }
    }
    // Sidebar placement and compilation are independent. Only displaying the
    // result needs to wait until VS Code finishes moving the view.
    const placement = focus && !this.restored ? this.restoreLocation() : null;
    clearTimeout(this.timer);
    this.timer = null;
    this.changes.clear();
    this.edit++;
    this.session = null;
    this.ready = false;
    this.luaText = undefined;
    this.sent = null;
    this.pending = source;
    if (!this.running) {
      this.running = this.buildPending(placement).finally(() => {
        this.running = null;
        if (this.changes.size) {
          void this.reload();
        }
      });
    }
    if (placement) {
      await placement;
    }
    // Leave the current webview untouched until the replacement is ready.
    if (focus && !this.disposed) {
      await vscode.commands.executeCommand("ziran.preview.focus");
    }
    await this.running;
    // Layout restoration can dispose the loading view; reveal the completed result.
    if (focus && !this.disposed && !this.view?.visible) {
      await vscode.commands.executeCommand("ziran.preview.focus");
    }
  }
  async restoreLocation() {
    this.restored = true;
    // RSCode places the view from the manifest and has no layout reset commands.
    if (vscode.env?.uriScheme === "rscode") {
      return;
    }
    this.relocating = true;
    try {
      // A fresh container identity also avoids an old cached Activity Bar default.
      await vscode.commands.executeCommand(
        "workbench.view.extension.ziran-preview.resetViewContainerLocation"
      );
      await vscode.commands.executeCommand("ziran.preview.resetViewLocation");
    } finally {
      this.relocating = false;
    }
  }
  async buildPending(placement) {
    while (this.pending && !this.disposed) {
      const source = this.pending;
      this.pending = null;
      const folders = vscode.workspace.workspaceFolders?.map(
        (folder) => folder.uri.fsPath
      );
      const sourceRoot = manifestRootFor(source, folders) || path.dirname(source);
      if (source !== this.source || !this.watchers.size) {
        this.watch([sourceRoot]);
      }
      this.source = source;
      this.assets = assetsDirectoryFor(source, folders);
      this.root = null;
      const hash = createHash("sha256").update(source).digest("hex").slice(0, 16);
      const output = path.join(this.context.globalStorageUri.fsPath, "build", hash);
      this.loading = true;
      this.error = null;
      try {
        const command = compilerFor(source);
        const stem = path.join(output, "index");
        const [result] = await Promise.all([
          this.compile(command, "web", stem),
          this.context.workspaceState.update("preview.source", source),
          placement
        ]);
        if (this.disposed) {
          break;
        }
        this.channel.append(result.stderr);
        collectDiagnostics(result.stderr, path.dirname(source), this.diagnostics);
        if (result.code !== 0) {
          throw Error(
            result.stderr.trim() || "Ziran build failed. See the Ziran output channel."
          );
        }
        const inspection = JSON.parse(result.stdout);
        const { modules } = inspection;
        this.entryInfo = entryDetails(inspection, source);
        this.channel.appendLine(this.entryInfo.text);
        this.watch([
          sourceRoot,
          ...(this.assets ? [this.assets] : []),
          ...modules
            .filter((module) => /\.(tsx?|lua|c|h|zx)$/.test(module.id))
            .map((module) =>
              path.dirname(path.resolve(path.dirname(source), module.id))
            )
        ]);
        // Module initializers can own the event loop and canvas without an
        // exported main or default UI, as in Lua/LÖVE applications.
        await fs.access(path.join(output, "index.html"));
        if (this.pending) {
          continue;
        }
        this.root = output;
        this.error = null;
        this.revision++;
      } catch (error) {
        this.error = error.message;
        this.channel.appendLine(`Preview build error: ${error.message}`);
      } finally {
        this.loading = false;
      }
      await this.render();
    }
  }
  compile(command, target, output) {
    const overlay = {};
    for (const document of vscode.workspace.textDocuments) {
      const { scheme, fsPath } = document.uri;
      if (
        (document.isDirty || this.edited.has(document)) &&
        scheme === "file" &&
        OVERLAY_PATTERN.test(fsPath) &&
        this.watches(fsPath)
      ) {
        overlay[fsPath] = document.getText();
      }
    }
    this.overlaid = new Set(Object.keys(overlay));
    // Stream the linked image without creating a file and public declarations
    // for each keystroke. The first build also supplies the browser host.
    const args =
      target === "zx"
        ? ["encode", this.source]
        : ["build", this.source, "--target", target, "-o", output];
    if (this.overlaid.size) {
      args.push("--overlay-stdin");
    }
    this.channel.appendLine(`$ ${command} ${args.join(" ")}`);
    return runCompiler(command, args, path.dirname(this.source), {
      environment:
        target === "web" ? { ZIRAN_WEB_PREVIEW: "1", ZIRAN_PREVIEW_INSPECT: "1" } : {},
      binary: target === "zx",
      input: this.overlaid.size ? JSON.stringify(overlay) : undefined
    });
  }
  watch(roots) {
    if (!this.documents) {
      this.documents = vscode.workspace.onDidChangeTextDocument(
        ({ document, contentChanges }) => {
          if (
            contentChanges.length &&
            document.uri.scheme === "file" &&
            OVERLAY_PATTERN.test(document.uri.fsPath)
          ) {
            // VS Code can deliver the first content change before isDirty
            // becomes true. The document already contains the new version.
            if (this.watches(document.uri.fsPath)) {
              this.edited.add(document);
              this.changed(document.uri, true);
            }
          }
        }
      );
      this.closed = vscode.workspace.onDidCloseTextDocument((document) => {
        const edited = this.edited.delete(document);
        if (this.overlaid.delete(document.uri.fsPath) || edited) {
          this.changed(document.uri);
        }
      });
    }
    const directories = [...new Set(roots.map((root) => path.resolve(root)))].sort(
      (a, b) => a.length - b.length
    );
    const selected = directories.filter(
      (root, index) =>
        !directories
          .slice(0, index)
          .some((parent) => root.startsWith(parent + path.sep))
    );
    for (const [root, watcher] of this.watchers) {
      if (!selected.includes(root)) {
        watcher.dispose();
        this.watchers.delete(root);
      }
    }
    for (const root of selected) {
      if (this.watchers.has(root)) {
        continue;
      }
      const watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(root, "**/*")
      );
      watcher.onDidChange((uri) => this.changed(uri));
      watcher.onDidCreate((uri) => this.changed(uri));
      watcher.onDidDelete((uri) => this.changed(uri));
      this.watchers.set(root, watcher);
    }
  }
  watches(file) {
    if (file === this.source) {
      return true;
    }
    const root = [...this.watchers.keys()].find((root) =>
      file.startsWith(root + path.sep)
    );
    return (
      root &&
      !path
        .relative(root, file)
        .split(path.sep)
        .some((part) => ["build", "node_modules", ".git"].includes(part))
    );
  }
  saved(document) {
    this.edited.delete(document);
    this.overlaid.delete(document.uri.fsPath);
    this.changed(document.uri);
  }
  changed(uri, editing = false) {
    if (
      this.disposed ||
      !this.source ||
      !(
        REBUILD_PATTERN.test(uri.fsPath) ||
        path.basename(uri.fsPath) === "assets" ||
        (this.assets && uri.fsPath.startsWith(this.assets + path.sep))
      ) ||
      !this.watches(uri.fsPath)
    ) {
      return;
    }
    this.changes.add(uri.fsPath);
    this.edit++;
    clearTimeout(this.timer);
    this.timer = null;
    if (editing) {
      // Start on this event. While a compile is in flight, reload() collects
      // newer edits into a single snapshot instead of queueing every version.
      void this.reload();
    } else {
      // A save can emit several file watcher events, including a rename.
      this.timer = setTimeout(() => {
        this.timer = null;
        void this.reload();
      }, 8);
    }
  }
  reloadError(message) {
    this.channel.appendLine(`Preview update error: ${message}`);
    // Lua reports a line only. The Problems API also expects a column.
    const diagnostic = message.replace(/^(.+\.lua:\d+):\s+/, "$1:1: ");
    collectDiagnostics(diagnostic, path.dirname(this.source), this.diagnostics);
  }
  async reload() {
    if (
      this.disposed ||
      this.updating ||
      !this.view ||
      !this.changes.size ||
      this.timer
    ) {
      return;
    }
    const source = this.source;
    if (this.running) {
      return;
    }
    if (
      !this.root ||
      [...this.changes].some((file) =>
        ["ziran.lock", "ziran.toml", "native.json", "assets"].includes(
          path.basename(file)
        )
      )
    ) {
      await this.open(source, { focus: false }).catch((error) =>
        this.channel.appendLine(error.message)
      );
      return;
    }
    if (!this.ready) {
      return;
    }
    const { session, edit: id, view } = this;
    const start = Date.now();
    const current = () =>
      !this.disposed && this.session === session && this.edit === id;
    this.updating = true;
    let failed = false;
    try {
      let update;
      if (
        source.endsWith(".lua") &&
        this.changes.size === 1 &&
        this.changes.has(source)
      ) {
        const document = vscode.workspace.textDocuments.find(
          (document) =>
            (document.isDirty || this.edited.has(document)) &&
            document.uri.scheme === "file" &&
            document.uri.fsPath === source
        );
        if (document) {
          this.overlaid.add(source);
        } else {
          this.overlaid.delete(source);
        }
        const text = document ? document.getText() : await fs.readFile(source, "utf8");
        if (this.luaText === text) {
          return;
        }
        // Static imports need the project linker. A custom love.run also owns
        // its frame closure, which can only be replaced by starting that image.
        if (!/\brequire\s*[("'\[]|\blove\s*\.\s*run\b/.test(text)) {
          update = { kind: "lua", path: path.basename(source), source: text };
        }
      }
      if (!update) {
        let bytes;
        if (source.endsWith(".zx")) {
          bytes = await fs.readFile(source);
        } else {
          const result = await this.compile(compilerFor(source), "zx");
          if (result.code) {
            throw Error(result.stderr.trim() || "ZX compilation failed.");
          }
          bytes = result.stdout;
        }
        update = {
          kind: "zx",
          image: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length)
        };
      }
      if (!current()) {
        return;
      }
      this.sent = { id, start };
      this.luaText = update.source;
      if (
        !(await view.webview.postMessage({
          type: "preview-update",
          session,
          id,
          update
        }))
      ) {
        throw Error("The preview is unavailable. Use Refresh Preview to reconnect.");
      }
    } catch (error) {
      if (current()) {
        failed = true;
        this.sent = null;
        this.luaText = undefined;
        this.reloadError(error.message);
        await view.webview.postMessage({
          type: "preview-update",
          session,
          id,
          error: error.message
        });
      }
    } finally {
      this.updating = false;
      if (current()) {
        // Keep failed dependency edits pending so the next entry edit must
        // compile the whole image with the corrected imports as well.
        if (!failed) {
          this.changes.clear();
        }
      } else if (!this.timer) {
        void this.reload();
      }
    }
  }
  dispose() {
    this.files.dispose();
    this.disposed = true;
    this.edited.clear();
    this.documents?.dispose();
    this.closed?.dispose();
    this.pending = null;
    clearTimeout(this.timer);
    for (const watcher of this.watchers.values()) {
      watcher.dispose();
    }
    this.watchers.clear();
  }
}
module.exports = { Preview, REBUILD_PATTERN };

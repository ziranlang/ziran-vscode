import assert from "node:assert/strict";
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  mkdirSync,
  chmodSync,
  readFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Module, { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { test, after } from "node:test";

const require = createRequire(import.meta.url),
  disposable = { dispose() {} };
const commands = new Map(),
  providers = new Map(),
  diagnostics = new Map(),
  executed = [];
let pickSelection = undefined,
  manifestHits = {};
const vscode = {
  EventEmitter: class {
    event = () => disposable;
    dispose() {}
  },
  commands: {
    registerCommand(name, callback) {
      commands.set(name, callback);
      return disposable;
    },
    async executeCommand(name) {
      executed.push(name);
    }
  },
  window: {
    createOutputChannel: () => ({ append() {}, appendLine() {}, dispose() {} }),
    registerCustomEditorProvider: (name, provider) => {
      providers.set(name, provider);
      return disposable;
    },
    registerWebviewViewProvider: (name, provider) => {
      providers.set(name, provider);
      return disposable;
    },
    showErrorMessage: async () => {},
    showInformationMessage: async () => {},
    showQuickPick: async (items) => (pickSelection ? pickSelection(items) : undefined),
    createTerminal: () => ({ show() {}, sendText() {} })
  },
  languages: {
    createDiagnosticCollection: () => ({
      set(uri, list) {
        diagnostics.set(uri.fsPath, list);
      },
      clear() {
        diagnostics.clear();
      },
      dispose() {}
    })
  },
  workspace: {
    workspaceFolders: [],
    textDocuments: [],
    getConfiguration: () => ({ get: () => "" }),
    findFiles: async (pattern) => manifestHits[String(pattern)] || [],
    onDidSaveTextDocument: () => disposable,
    onDidChangeConfiguration: () => disposable
  },
  Uri: { file: (fsPath) => ({ fsPath }) },
  Range: class {
    constructor(...args) {
      this.values = args;
    }
  },
  Diagnostic: class {
    constructor(range, message, severity) {
      Object.assign(this, { range, message, severity });
    }
  },
  DiagnosticSeverity: { Error: 0 }
};
const original = Module._resolveFilename;
Module._resolveFilename = function (name, ...rest) {
  return name === "vscode" ? "vscode-mock" : original.call(this, name, ...rest);
};
require.cache["vscode-mock"] = {
  id: "vscode-mock",
  filename: "vscode-mock",
  loaded: true,
  exports: vscode
};
const { activate } = require("../src/extension.js");
const { compilerFor, sourceFor, quote } = require("../src/cli.js");
const { collectDiagnostics } = require("../src/diagnostics.js");
const { REBUILD_PATTERN } = require("../src/preview.js");
const {
  parseManifest,
  manifestEntries,
  assetsDirectoryFor
} = require("../src/project.js");
const package_ = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8")
);
const scratch = mkdtempSync(path.join(tmpdir(), "ziran-extension-"));
const state = new Map();
const context = {
  subscriptions: [],
  globalStorageUri: { fsPath: scratch },
  workspaceState: {
    get: (key, value) => state.get(key) ?? value,
    async update(key, value) {
      state.set(key, value);
    }
  }
};
activate(context);
after(() => {
  for (const subscription of context.subscriptions) {
    subscription.dispose();
  }
  rmSync(scratch, { recursive: true, force: true });
});
test("activation exposes Ziran commands, its sidebar, and the ZX viewer", () => {
  assert.ok(package_.activationEvents.includes("workspaceContains:ziran.toml"));
  assert.deepEqual(
    [...commands.keys()],
    ["ziran.preview", "ziran.refreshPreview", "ziran.build", "ziran.run"]
  );
  assert.ok(providers.has("ziran.preview"));
  assert.ok(providers.has("ziran.moduleViewer"));
});
test("WebKit preview errors retain the message and frames", () => {
  const { livePreview } = require("../src/live.js");
  class HTMLScriptElement {}
  const listeners = {};
  const notice = {};
  let report;
  runInNewContext(`(${livePreview.toString()})(editor, "session")`, {
    addEventListener: (name, listener) => (listeners[name] = listener),
    document: { getElementById: () => notice },
    editor: { postMessage: (message) => (report = message) },
    Error,
    ErrorEvent: class {},
    HTMLScriptElement
  });
  const target = new HTMLScriptElement();
  target.src = "optional.js";
  target.onerror = () => {};
  listeners.error({ target });
  assert.equal(report, undefined);
  target.onerror = null;
  listeners.error({ target });
  assert.equal(report.message, "Cannot load preview script: optional.js");
  const reason = new Error("WebAssembly compilation failed");
  reason.stack = "instantiate@index.js:42";
  listeners.unhandledrejection({ reason });
  assert.equal(
    report.message,
    "Error: WebAssembly compilation failed\ninstantiate@index.js:42"
  );
  assert.equal(notice.textContent, report.message);
});
test("direct TypeScript, Lua and C sources run without a manifest", async () => {
  const project = path.join(scratch, "project"),
    app = path.join(project, "apps", "habits", "app.tsx");
  mkdirSync(path.dirname(app), { recursive: true });
  writeFileSync(app, "export default function App(){return <p>Hello</p>}");
  const command = path.join(project, "ziran");
  writeFileSync(command, "#!/bin/sh\n");
  chmodSync(command, 0o755);
  assert.equal(compilerFor(app), command);
  assert.equal(await sourceFor({ fsPath: app }), app);
  const lua = path.join(project, "apps", "voyki", "main.lua");
  mkdirSync(path.dirname(lua), { recursive: true });
  writeFileSync(lua, "print(1)");
  assert.equal(await sourceFor({ fsPath: lua }), lua);
  const c = path.join(project, "apps", "cui", "main.c");
  mkdirSync(path.dirname(c), { recursive: true });
  writeFileSync(c, "#include <stdio.h>\n\nint main(void) {\n  return 0;\n}\n");
  assert.equal(await sourceFor({ fsPath: c }), c);
  assert.equal(quote("app's.tsx"), "'app'\\''s.tsx'");
});
test("C compiler line and column diagnostics point at the source", () => {
  collectDiagnostics(
    "/tmp/app.tsx:8:12: TS2322: wrong type\n",
    "/tmp",
    vscode.languages.createDiagnosticCollection()
  );
  const [diagnostic] = diagnostics.get("/tmp/app.tsx");
  assert.deepEqual(diagnostic.range.values, [7, 11, 7, 12]);
  assert.match(diagnostic.message, /TS2322/);
  assert.equal(diagnostic.source, "Ziran");
});
test("manifest parsing keeps the package entry and named entries", () => {
  const manifest = parseManifest(
    '# demo\n[package]\nname = "Voyki"\nentry = "main.lua" # main\n\n[entries]\nvoyki = "main.lua"\ncore = "core/main.c"\n'
  );
  assert.equal(manifest.entry, "main.lua");
  assert.deepEqual(manifest.entries, [
    { name: "voyki", file: "main.lua" },
    { name: "core", file: "core/main.c" }
  ]);
  assert.deepEqual(manifestEntries("/proj", manifest), [
    { label: "voyki", file: "/proj/main.lua" },
    { label: "core", file: "/proj/core/main.c" }
  ]);
});
test("workspace preview selects the app source without an editor or Android services", async () => {
  const root = path.join(scratch, "habits");
  mkdirSync(root);
  const file = path.join(root, "ziran.toml");
  writeFileSync(
    file,
    '[app]\nid = "habits"\nsource = "app.tsx"\n[entries.android]\n"alarms" = "ziran/host/alarms/service.json"\n'
  );
  writeFileSync(path.join(root, "app.tsx"), "export default ()=>{}");
  manifestHits = { "**/ziran.toml": [{ fsPath: file }] };
  try {
    assert.equal(await sourceFor(undefined), path.join(root, "app.tsx"));
  } finally {
    manifestHits = {};
  }
});
test("manifest projects preview their declared entries, asking when several exist", async () => {
  const multi = path.join(scratch, "multi");
  mkdirSync(path.join(multi, "voyki"), { recursive: true });
  writeFileSync(
    path.join(multi, "ziran.toml"),
    '[package]\nname = "Demos"\nentry = "counter.tsx"\n\n[entries]\nvoyki = "voyki/main.lua"\ncounter = "counter.tsx"\n'
  );
  writeFileSync(path.join(multi, "voyki", "main.lua"), "print(1)");
  writeFileSync(path.join(multi, "counter.tsx"), "export default ()=>{}");
  vscode.workspace.workspaceFolders = [{ uri: { fsPath: multi } }];
  manifestHits = { "**/ziran.toml": [{ fsPath: path.join(multi, "ziran.toml") }] };
  let asked = undefined;
  pickSelection = (items) => {
    asked = items;
    return items.find((item) => item.label === "voyki");
  };
  assert.equal(await sourceFor(undefined), path.join(multi, "voyki", "main.lua"));
  assert.equal(asked.length, 2);
  assert.ok(asked.every((item) => item.description && item.file));
  const single = path.join(scratch, "single");
  mkdirSync(single, { recursive: true });
  writeFileSync(path.join(single, "ziran.toml"), '[package]\nentry = "app.tsx"\n');
  writeFileSync(path.join(single, "app.tsx"), "export default ()=>{}");
  manifestHits = { "**/ziran.toml": [{ fsPath: path.join(single, "ziran.toml") }] };
  pickSelection = () => {
    throw Error("must not ask for a single entry");
  };
  assert.equal(await sourceFor(undefined), path.join(single, "app.tsx"));
  const two = path.join(scratch, "two");
  mkdirSync(two, { recursive: true });
  writeFileSync(path.join(two, "ziran.toml"), '[entries]\na = "a.tsx"\nb = "b.tsx"\n');
  writeFileSync(path.join(two, "a.tsx"), "export default ()=>{}");
  writeFileSync(path.join(two, "b.tsx"), "export default ()=>{}");
  manifestHits = { "**/ziran.toml": [{ fsPath: path.join(two, "ziran.toml") }] };
  pickSelection = () => undefined;
  assert.equal(await sourceFor(undefined), undefined);
  pickSelection = undefined;
  manifestHits = {};
  vscode.workspace.workspaceFolders = [];
});
test("the assets directory resolves beside the entry and stops at the project root", () => {
  const base = path.join(scratch, "assets-proj");
  mkdirSync(path.join(base, "assets"), { recursive: true });
  mkdirSync(path.join(base, "apps", "demo"), { recursive: true });
  writeFileSync(
    path.join(base, "ziran.toml"),
    '[package]\nentry = "apps/demo/app.tsx"\n'
  );
  assert.equal(
    assetsDirectoryFor(path.join(base, "apps", "demo", "app.tsx"), [base]),
    path.join(base, "assets")
  );
  const plain = path.join(scratch, "plain");
  mkdirSync(plain, { recursive: true });
  assert.equal(assetsDirectoryFor(path.join(plain, "app.tsx"), [plain]), null);
});
test("rebuild watchers cover every frontend and asset kind", () => {
  for (const name of [
    "app.tsx",
    "app.ts",
    "main.lua",
    "main.c",
    "conf.lua",
    "natives.c",
    "natives.h",
    "dew.css",
    "notes.txt",
    "logo.png",
    "pic.webp",
    "icon.svg",
    "photo.jpg",
    "song.ogg",
    "ziran.toml",
    "native.json",
    "app.zx"
  ]) {
    assert.ok(REBUILD_PATTERN.test(name), name);
  }
  assert.ok(!REBUILD_PATTERN.test("README.md"));
  assert.ok(!REBUILD_PATTERN.test("main.zi"));
  assert.ok(!REBUILD_PATTERN.test("main.zir"));
});
test("activation and menus cover every Ziran frontend without requiring app.tsx", () => {
  assert.ok(package_.activationEvents.includes("workspaceContains:**/ziran.toml"));
  assert.ok(package_.activationEvents.includes("onLanguage:lua"));
  assert.ok(package_.activationEvents.includes("onLanguage:c"));
  const title = package_.contributes.menus["editor/title"][0].when;
  const explorer = package_.contributes.menus["explorer/context"][0].when;
  assert.match(title, /resourceExtname == \.lua/);
  assert.match(explorer, /resourceFilename == ziran\.toml/);
  assert.ok(!/app\.tsx/.test(title + explorer));
});
test("sidebar loads its built app directly and escapes compiler failures", async () => {
  const provider = providers.get("ziran.preview"),
    view = {
      webview: {
        onDidReceiveMessage() {
          return disposable;
        },
        cspSource: "https://preview.invalid",
        asWebviewUri: (uri) => ({
          toString: () => "https://preview.invalid" + uri.fsPath
        })
      },
      onDidDispose() {
        return disposable;
      }
    };
  await provider.resolveWebviewView(view);
  assert.match(view.webview.html, /Preview App/);
  assert.deepEqual(executed.slice(0, 2), [
    "workbench.view.extension.ziran-preview.resetViewContainerLocation",
    "ziran.preview.resetViewLocation"
  ]);
  const output = path.join(scratch, "web");
  mkdirSync(output);
  writeFileSync(
    path.join(output, "index.html"),
    '<!doctype html><html><body><script type="module" src="./main.js"></script></body></html>'
  );
  provider.root = output;
  provider.source = "/tmp/app.tsx";
  await provider.render();
  assert.match(view.webview.html, /<base href="https:\/\/preview\.invalid/);
  assert.match(
    view.webview.html,
    /<style nonce="[a-f0-9]+">html,body\{margin:0;padding:0\}<\/style>/
  );
  assert.match(view.webview.html, /main\.js\?revision=/);
  assert.match(view.webview.html, /unhandledrejection/);
  assert.match(view.webview.html, /acquireVsCodeApi/);
  assert.deepEqual(view.webview.options.localResourceRoots, [{ fsPath: output }]);
  provider.error = "<script>invalid</script>";
  await provider.render();
  assert.ok(!view.webview.html.includes("<script>invalid"));
  assert.match(view.webview.html, /&lt;script&gt;invalid/);
  assert.ok(!view.webview.html.includes("<iframe"));
});
test("previews declare the app assets base for the assets web provider", async () => {
  const provider = providers.get("ziran.preview");
  provider.error = null;
  provider.source = null;
  provider.root = null;
  const view = {
    webview: {
      onDidReceiveMessage() {
        return disposable;
      },
      cspSource: "https://preview.invalid",
      asWebviewUri: (uri) => ({
        toString: () => "https://preview.invalid" + uri.fsPath
      })
    },
    onDidDispose() {
      return disposable;
    }
  };
  const assets = path.join(scratch, "assets-demo", "assets");
  mkdirSync(assets, { recursive: true });
  const output = path.join(scratch, "web-assets");
  mkdirSync(output);
  writeFileSync(
    path.join(output, "index.html"),
    '<!doctype html><html><body><script type="module" src="./index.js"></script></body></html>'
  );
  await provider.resolveWebviewView(view);
  provider.assets = assets;
  provider.root = output;
  provider.source = "/tmp/app.tsx";
  await provider.render();
  assert.match(
    view.webview.html,
    /<meta name="ziran-assets-base" content="https:\/\/preview\.invalid[^"]*\/assets\/"/
  );
  assert.deepEqual(view.webview.options.localResourceRoots, [
    { fsPath: output },
    { fsPath: assets }
  ]);
  assert.match(view.webview.html, /index\.js\?revision=/);
  provider.assets = null;
  provider.root = null;
  provider.source = null;
});

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Module from 'node:module';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);

const disposable = { dispose() {} };
const registered = [];
const providers = [];

class Position {
  constructor(line, character) { this.line = line; this.character = character; }
  translate(lineDelta, characterDelta) {
    return new Position(this.line + lineDelta, this.character + characterDelta);
  }
}

const vscode = {
  commands: {
    registerCommand(name) { registered.push(name); return disposable; },
    executeCommand() {},
  },
  window: {
    createOutputChannel: () => ({ append() {}, appendLine() {}, show() {}, dispose() {} }),
    registerCustomEditorProvider: (viewType) => { providers.push(viewType); return disposable; },
    activeTextEditor: undefined,
    showErrorMessage: async () => undefined,
    showInformationMessage: async () => undefined,
    showQuickPick: async () => null,
    createTerminal: () => ({ show() {}, sendText() {} }),
  },
  languages: {
    createDiagnosticCollection: () => ({ set() {}, delete() {}, clear() {}, dispose() {} }),
    registerCompletionItemProvider: (languages, provider) => { providers.push(provider); return disposable; },
  },
  workspace: {
    getConfiguration: () => ({ get: () => '' }),
    workspaceFolders: [],
  },
  extensions: { getExtension: () => undefined },
  env: { openExternal: async () => undefined },
  Uri: {
    file: (fsPath) => ({ fsPath }),
    parse: (value) => ({ value }),
  },
  Range: class { constructor(start, end) { this.start = start; this.end = end; } },
  Position,
  Diagnostic: class { constructor(range, message, severity) { this.range = range; this.message = message; this.severity = severity; } },
  DiagnosticSeverity: { Error: 0 },
  CompletionItem: class { constructor(label, kind) { this.label = label; this.kind = kind; } },
  CompletionItemKind: { Module: 8 },
};

const resolveFilename = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (request === 'vscode') return 'vscode-mock';
  return resolveFilename.call(this, request, ...rest);
};
require.cache['vscode-mock'] = { id: 'vscode-mock', filename: 'vscode-mock', loaded: true, exports: vscode };
const { activate } = require('../extension.cjs');

const subscriptions = [];
activate({ subscriptions });

test('activation registers the Zi commands, the module viewer, and import completions', () => {
  assert.deepEqual(registered.slice().sort(), ['zi.build', 'zi.run', 'zi.web']);
  assert.ok(providers.includes('zi.moduleViewer'));
  const completions = providers.find((provider) => provider && provider.provideCompletionItems);
  assert.ok(completions);
});

test('import completions list manifest modules', async () => {
  const project = mkdtempSync(path.join(tmpdir(), 'zi-extension-'));
  const nested = path.join(project, 'examples', 'two-counters');
  mkdirSync(nested, { recursive: true });
  writeFileSync(path.join(project, 'ziran.toml'), [
    '[app]',
    'id = "examples/two-counters"',
    'source = "host.tsx"',
    '',
    '[modules."ziran/math"]',
    'source = "../../modules/math/math.ts"',
    'kind = "library"',
    '',
  ].join('\n'));
  const source = path.join(nested, 'host.tsx');
  writeFileSync(source, 'import { twice } from "ziran/ma"');
  const document = {
    uri: { fsPath: source },
    lineAt: () => ({ text: 'import { twice } from "ziran/ma"' }),
  };
  const position = new Position(0, 30);
  try {
    const completions = providers.find((provider) => provider && provider.provideCompletionItems);
    const items = await completions.provideCompletionItems(document, position);
    assert.deepEqual(items.map((item) => item.label), ['ziran/math']);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

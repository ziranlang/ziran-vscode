const { createHash } = require('node:crypto');

const RECORD = { APP_ID: 0x0b, IMPORT: 0x0c, EXPORT: 0x0d, END: 0xff };
const KINDS = { TAO1: 'app', AO01: 'library' };

function u16(data, at) { return data[at] | (data[at + 1] << 8); }

function readString(data, at) {
  const length = u16(data, at);
  if (at + 2 + length > data.length) throw new Error('truncated string record');
  return [data.slice(at + 2, at + 2 + length).toString('utf8'), at + 2 + length];
}

// Zi module images share one module prefix in both kinds. Apps ("TAO1")
// continue with view and state records; libraries ("AO01") end at REC_END.
function parseModuleImage(buffer) {
  const data = Buffer.from(buffer);
  if (data.length < 9) throw new Error('truncated module image');
  const magic = data.slice(0, 4).toString('latin1');
  const kind = KINDS[magic];
  if (!kind) throw new Error(`not a Zi module image (magic ${JSON.stringify(magic)})`);
  const version = data[4];
  const expectedVersion = kind === 'app' ? 3 : 1;
  if (version !== expectedVersion) throw new Error(`unsupported ${kind} image version ${version}`);
  let at = 8;
  if (data[at] !== RECORD.APP_ID) throw new Error('image does not start with a module record');
  at += 1;
  let id;
  [id, at] = readString(data, at);
  const imports = [];
  const exports = [];
  while (at < data.length) {
    const tag = data[at];
    if (tag === RECORD.IMPORT) {
      at += 1;
      const appFlag = data[at];
      at += 1;
      let name;
      let importId;
      [name, at] = readString(data, at);
      [importId, at] = readString(data, at);
      const importKind = appFlag === 0 ? 'library' : appFlag === 1 ? 'app' : 'wildcard';
      imports.push({ name, id: importId, kind: importKind });
    } else if (tag === RECORD.EXPORT) {
      at += 1;
      let name;
      [name, at] = readString(data, at);
      const isPublic = data[at] === 1;
      at += 1;
      const arity = data[at];
      at += 1;
      const codeLength = u16(data, at);
      at += 2;
      if (at + codeLength > data.length) throw new Error('truncated export record');
      at += codeLength;
      exports.push({ name, public: isPublic, arity, bytes: codeLength });
    } else break;
  }
  const info = { kind, version, id, imports, exports, size: data.length };
  if (kind === 'library') {
    if (at + 1 !== data.length || data[at] !== RECORD.END) {
      info.trailing = data.length - at;
    }
  } else {
    info.views = data.length - at;
  }
  info.sha256 = createHash('sha256').update(data).digest('hex');
  return info;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function moduleHtml(info) {
  const importRows = info.imports.map((entry) =>
    `<tr><td><code>${escapeHtml(entry.name)}</code></td><td><code>${escapeHtml(entry.id)}</code></td><td>${escapeHtml(entry.kind)}</td></tr>`).join('');
  const exportRows = info.exports.map((entry) =>
    `<tr><td><code>${escapeHtml(entry.name)}</code></td><td>${entry.arity}</td><td>${entry.public ? 'public' : 'local'}</td><td>${entry.bytes}</td></tr>`).join('');
  const trailing = info.trailing === undefined ? '' :
    `<p class="warn">${info.trailing} unexpected trailing bytes after the module prefix</p>`;
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><style>
body { font-family: var(--vscode-editor-font-family); margin: 12px; color: var(--vscode-editor-foreground); }
h1 { font-size: 1.2em; } h2 { font-size: 1em; }
table { border-collapse: collapse; margin: 6px 0; }
td, th { border: 1px solid var(--vscode-panel-border); padding: 2px 8px; text-align: left; }
.warn { color: var(--vscode-errorForeground); }
.hash { opacity: 0.8; font-size: 0.85em; }
</style></head><body>
<h1>${escapeHtml(info.id)}</h1>
<p>${escapeHtml(info.kind)} image, version ${info.version}, ${info.size} bytes</p>
<p class="hash">sha256 ${escapeHtml(info.sha256)}</p>
${trailing}
<h2>Imports (${info.imports.length})</h2>
${info.imports.length ? `<table><tr><th>name</th><th>module</th><th>kind</th></tr>${importRows}</table>` : '<p>none</p>'}
<h2>Exports (${info.exports.length})</h2>
${info.exports.length ? `<table><tr><th>name</th><th>arity</th><th>visibility</th><th>code bytes</th></tr>${exportRows}</table>` : '<p>none</p>'}
</body></html>`;
}

function registerModuleViewer(context) {
  const vscode = require('vscode');
  const provider = {
    openCustomDocument(uri) { return { uri, dispose() {} }; },
    async resolveCustomEditor(document, webviewPanel) {
      webviewPanel.webview.options = { enableScripts: false };
      const fs = require('node:fs/promises');
      let html;
      try {
        html = moduleHtml(parseModuleImage(await fs.readFile(document.uri.fsPath)));
      } catch (error) {
        html = `<!DOCTYPE html><html><body style="font-family: sans-serif; color: var(--vscode-errorForeground)">${escapeHtml(error.message)}</body></html>`;
      }
      webviewPanel.webview.html = html;
    },
  };
  context.subscriptions.push(vscode.window.registerCustomEditorProvider('zi.moduleViewer', provider,
    { supportsMultipleEditorsPerDocument: false }));
}

module.exports = { parseModuleImage, moduleHtml, registerModuleViewer };

const { execFile } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { parse } = require('@iarna/toml');
const vscode = require('vscode');
const { registerModuleViewer } = require('./tao-module.cjs');

const MANIFESTS = ['ziran.toml', 'tao.toml'];
const BINARIES = ['zi', 'tao'];

function quote(value) { return `'${value.replace(/'/g, `'\''`)}'`; }

function executable(file) {
  try { fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).isFile(); }
  catch { return false; }
}

// The zi CLI lives in a checkout's build directory; older trees name the
// binary tao during the zi rename.
async function ziCommand(manifest) {
  const configured = vscode.workspace.getConfiguration('zi').get('command', '');
  if (configured) return configured;
  const bases = [];
  if (manifest) {
    let dir = path.dirname(manifest);
    for (;;) {
      bases.push(path.join(dir, 'build'), path.join(dir, '..', 'tao', 'build'), path.join(dir, '..', 'zi', 'build'));
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  for (const folder of vscode.workspace.workspaceFolders || []) {
    const root = folder.uri.fsPath;
    bases.push(path.join(root, 'build'), path.join(root, '..', 'tao', 'build'), path.join(root, '..', 'zi', 'build'));
  }
  bases.push(path.join(os.homedir(), '.local', 'bin'));
  for (const base of bases) {
    for (const name of BINARIES) {
      const candidate = path.join(base, name);
      if (executable(candidate)) return candidate;
    }
  }
  return 'zi';
}

async function nearestManifest(fromFile) {
  let dir = path.dirname(fromFile);
  for (;;) {
    for (const name of MANIFESTS) {
      const candidate = path.join(dir, name);
      if (fs.existsSync(candidate)) return candidate;
    }
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

async function workspaceManifests() {
  const found = [];
  const walk = async (dir, depth) => {
    if (depth > 4) return;
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); }
    catch { return; }
    for (const entry of entries) {
      if (entry.isFile() && MANIFESTS.includes(entry.name)) found.push(path.join(dir, entry.name));
      else if (entry.isDirectory() && !['.git', 'build', 'dist', 'node_modules', 'backup', 'work'].includes(entry.name)) {
        await walk(path.join(dir, entry.name), depth + 1);
      }
    }
  };
  for (const folder of vscode.workspace.workspaceFolders || []) {
    await walk(folder.uri.fsPath, 0);
  }
  return [...new Set(found)];
}

async function currentManifest() {
  const active = vscode.window.activeTextEditor;
  if (active) {
    const manifest = await nearestManifest(active.document.uri.fsPath);
    if (manifest) return manifest;
  }
  const manifests = await workspaceManifests();
  if (manifests.length === 0) return null;
  if (manifests.length === 1) return manifests[0];
  return await vscode.window.showQuickPick(manifests, { placeHolder: 'Select a Ziran project manifest' }) || null;
}

function runCommand(command, args, cwd) {
  return new Promise((resolve) => {
    execFile(command, args, { cwd, maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) => {
      const code = error && typeof error.code === 'number' ? error.code : error ? 1 : 0;
      resolve({ code, stdout, stderr });
    });
  });
}

// Compiler errors arrive as "path:line: message" on stderr.
function collectDiagnostics(output, manifestDir, collection) {
  const byFile = new Map();
  for (const raw of output.split('\n')) {
    const match = /^(.+?):([0-9]+): (.+)$/.exec(raw.trim());
    if (!match) continue;
    const file = path.isAbsolute(match[1]) ? match[1] : path.join(manifestDir, match[1]);
    const line = Math.max(0, parseInt(match[2], 10) - 1);
    const diagnostic = new vscode.Diagnostic(new vscode.Range(line, 0, line, 240), match[3],
      vscode.DiagnosticSeverity.Error);
    diagnostic.source = 'zi';
    const list = byFile.get(file) || [];
    list.push(diagnostic);
    byFile.set(file, list);
  }
  collection.clear();
  for (const [file, list] of byFile) collection.set(vscode.Uri.file(file), list);
  return byFile.size;
}

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.map': 'application/json',
};

function serveDirectory(root) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((request, response) => {
      const requestPath = decodeURIComponent((request.url || '/').split('?')[0]);
      const relative = path.normalize(requestPath).replace(/^([.][.][/\\])+/, '');
      let file = path.join(root, relative);
      if (!file.startsWith(root)) {
        response.writeHead(403);
        response.end();
        return;
      }
      fs.stat(file, (error, stat) => {
        if (!error && stat.isDirectory()) file = path.join(file, 'index.html');
        fs.readFile(file, (readError, body) => {
          if (readError) {
            response.writeHead(404);
            response.end('not found');
            return;
          }
          response.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
          response.end(body);
        });
      });
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

async function showPreview(url) {
  const simpleBrowser = vscode.extensions.getExtension && vscode.extensions.getExtension('vscode.simple-browser');
  if (simpleBrowser) {
    await simpleBrowser.activate();
    await vscode.commands.executeCommand('simpleBrowser.show', url);
  } else {
    await vscode.env.openExternal(vscode.Uri.parse(url));
  }
}

function activate(context) {
  const channel = vscode.window.createOutputChannel('Zi');
  const diagnostics = vscode.languages.createDiagnosticCollection('zi-build');
  let previewServer = null;
  context.subscriptions.push(channel, diagnostics, { dispose() { if (previewServer) previewServer.close(); } });
  registerModuleViewer(context);

  workspaceManifests().then((manifests) => {
    if (manifests.length) void vscode.commands.executeCommand('setContext', 'zi.project', true);
  });

  const command = async () => {
    const manifest = await currentManifest();
    if (!manifest) {
      await vscode.window.showErrorMessage('No Ziran project found. Open a file inside a folder with a ziran.toml manifest.');
      return null;
    }
    return { manifest, dir: path.dirname(manifest), zi: await ziCommand(manifest) };
  };

  context.subscriptions.push(vscode.commands.registerCommand('zi.build', async () => {
    const project = await command();
    if (!project) return;
    channel.appendLine(`$ ${project.zi} build ${project.manifest}`);
    const result = await runCommand(project.zi, ['build', project.manifest], project.dir);
    channel.append(result.stdout);
    channel.append(result.stderr);
    const failures = collectDiagnostics(result.stderr, project.dir, diagnostics);
    if (result.code === 0) {
      await vscode.window.showInformationMessage('Zi build finished (build/graph.json).');
    } else {
      await vscode.window.showErrorMessage(failures
        ? 'Zi build failed. See Problems for compiler errors.'
        : 'Zi build failed. See the Zi output channel for details.');
    }
  }));

  context.subscriptions.push(vscode.commands.registerCommand('zi.run', async () => {
    const project = await command();
    if (!project) return;
    const terminal = vscode.window.createTerminal({ name: 'Zi', cwd: project.dir });
    terminal.show();
    terminal.sendText(`${quote(project.zi)} run ${quote(project.manifest)}`);
  }));

  context.subscriptions.push(vscode.commands.registerCommand('zi.web', async () => {
    const project = await command();
    if (!project) return;
    channel.appendLine(`$ ${project.zi} web ${project.manifest}`);
    const result = await runCommand(project.zi, ['web', project.manifest], project.dir);
    channel.append(result.stdout);
    channel.append(result.stderr);
    if (result.code !== 0) {
      await vscode.window.showErrorMessage('Zi web build failed. See the Zi output channel for details.');
      return;
    }
    const webRoot = path.join(project.dir, 'build', 'web');
    try {
      await fsp.access(path.join(webRoot, 'index.html'));
    } catch {
      await vscode.window.showErrorMessage(`The Zi web build produced no index.html under ${webRoot}.`);
      return;
    }
    if (previewServer) previewServer.close();
    previewServer = await serveDirectory(webRoot);
    const port = previewServer.address().port;
    await showPreview(`http://127.0.0.1:${port}/`);
  }));

  context.subscriptions.push(vscode.languages.registerCompletionItemProvider(['typescript', 'typescriptreact'], {
    async provideCompletionItems(document, position) {
      const manifest = await nearestManifest(document.uri.fsPath);
      if (!manifest) return null;
      const prefix = document.lineAt(position.line).text.slice(0, position.character);
      const typed = /['"]([A-Za-z0-9_./-]*)$/.exec(prefix);
      if (!typed || !/\b(?:from|import)\b/.test(prefix.slice(0, typed.index))) return null;
      let config;
      try { config = parse(await fsp.readFile(manifest, 'utf8')); }
      catch { return null; }
      const ids = new Set(Object.keys(config.modules || {}));
      if (config.app && config.app.id) ids.add(config.app.id);
      return [...ids].filter((id) => id.startsWith(typed[1])).map((id) => {
        const item = new vscode.CompletionItem(id, vscode.CompletionItemKind.Module);
        item.range = new vscode.Range(position.translate(0, -typed[1].length), position);
        return item;
      });
    },
  }));
}

function deactivate() {}

module.exports = { activate, deactivate };

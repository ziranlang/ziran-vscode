const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFile } = require("node:child_process");
const vscode = require("vscode");
const { manifestFor, manifestEntries } = require("./project");
const { compilerEnvironment } = require("./environment");

const ENTRY_PATTERN = /\.(tsx?|jsx?|lua|py|java|c)$/;

function executable(file) {
  try {
    return fs.statSync(file).isFile() && (fs.accessSync(file, fs.constants.X_OK), true);
  } catch {
    return false;
  }
}

function compilerFor(source) {
  const configured = vscode.workspace.getConfiguration("ziran").get("command", "");
  if (configured) {
    return configured;
  }
  const starts = [
    path.dirname(source),
    ...(vscode.workspace.workspaceFolders || []).map((f) => f.uri.fsPath)
  ];
  for (const start of starts) {
    let directory = start;
    for (;;) {
      const command = path.join(directory, "ziran");
      if (executable(command)) {
        return command;
      }
      const compiler = path.join(directory, "build", "ziran-compile");
      if (executable(compiler)) {
        return compiler;
      }
      const parent = path.dirname(directory);
      if (parent === directory) {
        break;
      }
      directory = parent;
    }
  }
  const installed = path.join(os.homedir(), ".local", "bin", "ziran");
  return executable(installed) ? installed : "ziran";
}

function isEntry(file) {
  return ENTRY_PATTERN.test(file) && !file.endsWith(".d.ts");
}

function isSource(file) {
  return isEntry(file) || /\.zx$/.test(file);
}

function relativeLabel(file, folders) {
  for (const folder of folders || []) {
    const relative = path.relative(folder, file);
    if (relative && !relative.startsWith("..")) {
      return relative;
    }
  }
  return path.basename(file);
}

async function entriesForWorkspace() {
  const folders = (vscode.workspace.workspaceFolders || []).map(
    (folder) => folder.uri.fsPath
  );
  const candidates = [];
  const seen = new Set();
  const push = (label, file) => {
    if (!seen.has(file)) {
      seen.add(file);
      candidates.push({ label, description: relativeLabel(file, folders), file });
    }
  };
  const manifests = await vscode.workspace.findFiles(
    "**/ziran.toml",
    "**/{node_modules,build,.git}/**",
    100
  );
  for (const found of manifests.sort((a, b) => a.fsPath.localeCompare(b.fsPath))) {
    const root = path.dirname(found.fsPath);
    for (const { label, file } of manifestEntries(root, manifestFor(root))) {
      push(label, file);
    }
  }
  if (!candidates.length) {
    const sources = await vscode.workspace.findFiles(
      "**/{app.tsx,app.ts,main.tsx,main.ts,main.lua,main.c}",
      "**/{node_modules,build,.git}/**",
      200
    );
    for (const file of sources.sort((a, b) => a.fsPath.localeCompare(b.fsPath))) {
      push(path.basename(file.fsPath), file.fsPath);
    }
  }
  return candidates;
}

async function sourceFor(uri, { save = true } = {}) {
  let source;
  if (uri && uri.fsPath && isSource(uri.fsPath)) {
    source = uri.fsPath;
  } else {
    const editor = vscode.window.activeTextEditor;
    if (editor && isEntry(editor.document.uri.fsPath)) {
      if (editor.document.isUntitled) {
        throw Error("Save the source before running it.");
      }
      source = editor.document.uri.fsPath;
    } else {
      const candidates = await entriesForWorkspace();
      if (!candidates.length) {
        throw Error(
          "No Ziran app entry found. Open a TypeScript, JavaScript, Lua, Python, Java or C source, or add a ziran.toml project manifest."
        );
      }
      if (candidates.length === 1) {
        source = candidates[0].file;
      } else {
        const picked = await vscode.window.showQuickPick(candidates, {
          placeHolder: "Select the app entry to run"
        });
        if (!picked) {
          return undefined;
        }
        source = picked.file;
      }
    }
  }
  // Include dirty imported documents even when they have no visible editor.
  // Builds read disk; document.save() also runs the editor's save participants.
  if (source && save) {
    for (const document of vscode.workspace.textDocuments) {
      if (
        !document.isUntitled &&
        document.uri.scheme === "file" &&
        document.isDirty &&
        !(await document.save())
      ) {
        throw Error("Files were not saved. Build cancelled.");
      }
    }
  }
  return source;
}

function runCompiler(
  command,
  args,
  cwd,
  { environment = {}, input, binary = false } = {}
) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      command,
      args,
      {
        cwd,
        env: { ...compilerEnvironment(cwd), ...environment },
        encoding: binary ? null : "utf8",
        maxBuffer: binary ? Infinity : 32 * 1024 * 1024
      },
      (error, stdout, stderr) =>
        resolve({
          code: error ? (typeof error.code === "number" ? error.code : 1) : 0,
          stdout,
          stderr: stderr?.toString() || (error ? error.message : "")
        })
    );
    if (input !== undefined) {
      child.stdin.on("error", (error) => {
        // A compiler that rejects its arguments can exit before reading stdin.
        // Keep its diagnostic in that case.
        if (error.code !== "EPIPE") {
          reject(error);
        }
      });
      child.stdin.end(input);
    }
  });
}

function quote(value) {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

module.exports = {
  ENTRY_PATTERN,
  compilerFor,
  isEntry,
  isSource,
  sourceFor,
  runCompiler,
  quote
};

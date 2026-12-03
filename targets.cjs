const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { conversionDiagnostics } = require('./diagnostics.cjs');
const { parse } = require('@iarna/toml');
const { manifestPath, projectRoot, runCommand: spawnCommand, safeEnvironment } = require('./preview.cjs');
const { binaryListing } = require('./disassembly.cjs');
const { ROUTES } = require('./conversion-routes.cjs');
const { moduleSource, sourceStem } = require('./module-index.cjs');
const { DEFAULT_PLATFORM, platformArtifact, platformList, platformStages, selectedPlatform } = require('./platforms.cjs');

const TARGETS = [
  { id: 'c', label: 'C' },
  { id: 'go', label: 'Go' },
  { id: 'typescript', label: 'TS' },
  { id: 'wasm', label: 'Wasm' },
  { id: 'native', label: 'Native' },
];
const DEFAULT_TARGETS = ['c', 'go', 'wasm', 'native'];

// The one table behind every tab list and every build. All targets share one
// chain, Source -> ZIR -> LIR -> Optimized -> ZX; a target shows its first
// SHARED stages of it, then its own output. Builds run only the steps for
// stages some enabled target shows, so no tab appears without its step and no
// step runs without a tab.
const CHAIN = [['source', 'Source'], ['zir', 'ZIR'], ['lowered', 'LIR'], ['optimized', 'Optimized'], ['zx', 'ZX']];
const IMPORT_STAGE = ['converted', 'Generated .zi'];
const TYPESCRIPT_STAGES = [['generated', 'TS'], ['reimported', 'Round-trip .zi'], ['rechecked', 'Round-trip ZIR']];
const typescriptSource = file => /\.tsx?$/.test(file || '') && !file.endsWith('.d.ts');
const sourceChain = file => typescriptSource(file) ? [CHAIN[0], IMPORT_STAGE, ...CHAIN.slice(1)] : CHAIN;
const TARGET_STAGES = {
  ...ROUTES,
  c: { shared: 2, own: [['generated', 'C'], ['assembly', 'Assembly'], ['binary', 'Binary']] },
  go: { shared: 2, own: [['generated', 'Go'], ['assembly', 'Assembly'], ['binary', 'Binary']] },
  wasm: { shared: 5, own: [['text', 'WAT'], ['binary', 'Binary']] },
  native: { shared: 5, own: [['assembly', 'Assembly'], ['binary', 'Binary']] },
  typescript: { shared: 2, own: TYPESCRIPT_STAGES },
};
// Source code generators other than the four above stop after ZIR too.
// Native ends in its PLATFORM's output: Assembly and Binary for a machine
// format, WAT and Binary for Wasm; the shared chain is the same on all.
function stagesOf(target, platform = null, file = '') {
  const entry = TARGET_STAGES[target] ||
    { shared: 2, own: [['generated', TARGETS.find((item) => item.id === target)?.label || target]] };
  const own = target === 'native' && platform ? platformStages(platform) : entry.own;
  const depth = entry.shared + (entry.shared && typescriptSource(file) ? 1 : 0);
  return [...sourceChain(file).slice(0, depth), ...own];
}
function chainFor(targets, file = '') {
  const depth = Math.max(2, ...targets.map((target) => (TARGET_STAGES[target] || { shared: 2 }).shared));
  return sourceChain(file).slice(0, depth + Number(typescriptSource(file))).map(([id]) => id);
}

// Every external command a build runs is reported to the observer, so tests
// can check each target's tabs against what its build actually executed.
const observer = { listener: null };
function observeCommands(listener) { observer.listener = listener; }
function runCommand(tool, args, cwd, environment) {
  observer.listener?.(path.basename(tool), args);
  return spawnCommand(tool, args, cwd, environment);
}
// Listings larger than this are cut; the hex view pages binaries instead.
const VIEW_TEXT_LIMIT = 4 * 1024 * 1024;

async function exists(file) {
  try { await fs.access(file); return true; }
  catch { return false; }
}

async function executable(file) {
  try { await fs.access(file, fsSync.constants.X_OK); return (await fs.stat(file)).isFile(); }
  catch { return false; }
}

// Resolve from an existing source or manifest resource: explicit setting first;
// current Kryon packages use the installed project-aware wrapper (or PATH) so
// their toolchain and local overrides select the compiler. Legacy Kryon apps
// use paths.ziran, then ancestor/sibling checkouts, user install, and PATH.
async function ziranCommand(file, vscode) {
  const configured = vscode.workspace.getConfiguration('ziran', vscode.Uri.file(file))
    .get('command', '');
  if (configured) return configured;
  const root = await projectRoot(file);
  if (root && await exists(path.join(root, 'ziran.toml'))) {
    const wrapper = path.join(os.homedir(), '.local', 'bin', 'ziran');
    return await exists(wrapper) ? wrapper : 'ziran';
  }
  if (root) {
    const ziran = await manifestPath(root, 'ziran', '../ziran');
    const command = path.join(ziran, 'build', 'bin', 'ziran');
    if (await exists(command)) return command;
  }
  let directory = path.dirname(file);
  while (true) {
    const command = path.join(directory, 'build', 'bin', 'ziran');
    if (await exists(command)) return command;
    const parent = path.dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  for (const folder of vscode.workspace.workspaceFolders || []) {
    const command = path.resolve(folder.uri.fsPath, '../ziran/build/bin/ziran');
    if (await exists(command)) return command;
  }
  const local = path.join(os.homedir(), '.local', 'bin', 'ziran');
  return await exists(local) ? local : 'ziran';
}

// Another tool of the Ziran toolchain behind COMMAND, such as zi2zx: beside
// the command, in a checkout above the file, in the toolchain a project pins,
// or in a checkout beside an open folder.
async function ziranTool(command, name, file, folders = [], searchPath = false) {
  const candidates = [];
  if (path.isAbsolute(command)) candidates.push(path.join(path.dirname(command), name));
  let directory = path.dirname(file);
  while (true) {
    candidates.push(path.join(directory, 'build', 'bin', name));
    const parent = path.dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  for (const folder of folders) candidates.push(path.resolve(folder, '../ziran/build/bin', name));
  for (const candidate of candidates) if (await executable(candidate)) return candidate;
  const project = await packageRoot(file);
  if (project) {
    const located = await runCommand(command, ['pkg', 'path', 'ziran'], project);
    const checkout = located.code === 0 ? located.stdout.trim().split(/\r?\n/).pop() : '';
    if (checkout && await executable(path.join(checkout, 'build', 'bin', name))) {
      return path.join(checkout, 'build', 'bin', name);
    }
  }
  const installed = path.join(os.homedir(), '.local', 'share', 'ziran', 'bootstrap', 'build', 'bin', name);
  if (['zi2ts', 'ts2zi'].includes(name) && await executable(installed)) return installed;
  const local = path.join(os.homedir(), '.local', 'bin', name);
  if (await executable(local)) return local;
  if (searchPath) {
    for (const directory of (process.env.PATH || '').split(path.delimiter)) {
      if (directory && await executable(path.resolve(directory, name))) return path.resolve(directory, name);
    }
  }
  return null;
}

// The Ziran package a file belongs to: the nearest directory with a
// ziran.toml, or null for a lone file.
async function packageRoot(file) {
  let directory = path.dirname(file);
  while (true) {
    if (await exists(path.join(directory, 'ziran.toml'))) return directory;
    const parent = path.dirname(directory);
    if (parent === directory) return null;
    directory = parent;
  }
}

// Standard modules that belong to a checkout's build/bin/ziran.
function commandStd(command) {
  const bin = path.dirname(command);
  if (path.basename(bin) !== 'bin' || path.basename(path.dirname(bin)) !== 'build') return null;
  return path.join(path.dirname(path.dirname(bin)), 'std');
}

// The packages a source imports by qualified name, as in `#import "kryon/text"`
// or `Text :: #import "kryon/text";`. The standard library is not a package.
function importedPackages(source) {
  const names = new Set();
  for (const target of importedModules(source)) {
    const name = target.split('/')[0];
    if (target.includes('/') && name !== 'std') names.add(name);
  }
  return names;
}

async function readManifest(directory) {
  try { return parse(await fs.readFile(path.join(directory, 'ziran.toml'), 'utf8')); }
  catch { return null; }
}

// A checkout of package NAME: NAME/ or ORG/NAME/ beside the file or one of
// its ancestors, or beside an open folder, whose ziran.toml names NAME.
const packageCache = new Map();
async function findPackage(name, starts) {
  const key = `${name}\0${starts.join('\0')}`;
  const cached = packageCache.get(key);
  if (cached && Date.now() - cached.time < 30000) return cached.result;
  const result = (async () => {
    const seen = new Set();
    for (const start of starts) {
      let directory = start;
      while (true) {
        if (!seen.has(directory)) {
          seen.add(directory);
          const candidates = [path.join(directory, name)];
          try {
            for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
              if (entry.isDirectory() && !entry.name.startsWith('.') &&
                  !['build', 'node_modules', 'proc', 'sys', 'dev'].includes(entry.name)) {
                candidates.push(path.join(directory, entry.name, name));
              }
            }
          } catch {}
          for (const candidate of candidates) {
            const manifest = await readManifest(candidate);
            if (manifest?.package?.name === name) return { root: candidate, manifest };
          }
        }
        const parent = path.dirname(directory);
        if (parent === directory) break;
        directory = parent;
      }
    }
    return null;
  })();
  packageCache.set(key, { time: Date.now(), result });
  return result;
}

// The directories that serve a package's `NAME/MODULE` imports outside a
// project: its module roots and the folders of its exported modules.
async function packageDirectories(root, manifest) {
  const roots = Array.isArray(manifest.package?.module_roots) ? manifest.package.module_roots :
    await exists(path.join(root, 'src')) ? ['src'] : ['.'];
  const directories = roots.map((entry) => path.resolve(root, entry));
  for (const file of Object.values(manifest.exports || {})) {
    if (typeof file === 'string') directories.push(path.dirname(path.resolve(root, file)));
  }
  const found = [];
  for (const directory of directories) {
    if (!found.includes(directory) && await exists(directory)) found.push(directory);
  }
  return found;
}

// `NAME=DIR` module paths for the packages a lone file (or a file beside it)
// imports by qualified name: `ziran.packagePaths` first, then a checkout found
// beside the file or an open folder.
async function packageModulePaths(file, vscode) {
  const directory = path.dirname(file);
  const names = new Set();
  let entries = [];
  try { entries = await fs.readdir(directory); } catch {}
  for (const entry of entries.filter((name) => /\.(zi|tsx?)$/.test(name))) {
    try {
      for (const name of importedPackages(await fs.readFile(path.join(directory, entry), 'utf8'))) {
        names.add(name);
      }
    } catch {}
  }
  if (!names.size) return [];
  const uri = vscode.Uri.file(file);
  const folder = vscode.workspace.getWorkspaceFolder?.(uri);
  const base = folder ? folder.uri.fsPath : directory;
  const configured = vscode.workspace.getConfiguration('ziran', uri).get('packagePaths', {}) || {};
  const starts = [directory, ...(vscode.workspace.workspaceFolders || []).map((item) => item.uri.fsPath)];
  const paths = [];
  for (const name of [...names].sort()) {
    let found = null;
    if (typeof configured[name] === 'string') {
      const root = path.resolve(base, configured[name]);
      const manifest = await readManifest(root);
      found = { root, manifest: manifest || { package: { module_roots: ['.'] } } };
    }
    found ||= await findPackage(name, starts);
    if (!found) continue;
    for (const entry of await packageDirectories(found.root, found.manifest)) {
      paths.push(`${name}=${entry}`);
    }
  }
  return paths;
}

function resolveModulePath(base, entry) {
  const named = /^([A-Za-z_][\w-]*)=(.+)$/.exec(entry);
  return named ? `${named[1]}=${path.resolve(base, named[2])}` : path.resolve(base, entry);
}

async function modulePaths(file, command, vscode) {
  const folder = vscode.workspace.getWorkspaceFolder?.(vscode.Uri.file(file));
  const base = folder ? folder.uri.fsPath : path.dirname(file);
  const configured = vscode.workspace.getConfiguration('ziran', vscode.Uri.file(file))
    .get('modulePaths', []);
  const project = await packageRoot(file);
  const candidates = [project ? null : commandStd(command), ...configured.map((entry) => resolveModulePath(base, entry))];
  const paths = [];
  for (const candidate of candidates) {
    const directory = candidate && candidate.replace(/^[A-Za-z_][\w-]*=/, '');
    if (candidate && !paths.includes(candidate) && await exists(directory)) paths.push(candidate);
  }
  // A project resolves packages through its lock and refuses NAME=DIR.
  if (!project) {
    for (const entry of await packageModulePaths(file, vscode)) {
      if (!paths.includes(entry)) paths.push(entry);
    }
  }
  return paths;
}

function enabledTargets(file, vscode) {
  const configured = vscode.workspace.getConfiguration('ziran', vscode.Uri.file(file))
    .get('previewTargets', DEFAULT_TARGETS);
  const selected = configured.map(id => id === 'zx' ? 'native' : id);
  return TARGETS.map((target) => target.id).filter((id) => selected.includes(id));
}

// The platform the Native target and Run use, from `ziran.previewPlatform`.
function configuredPlatform(file, vscode) {
  return vscode.workspace.getConfiguration('ziran', vscode.Uri.file(file)).get('previewPlatform', DEFAULT_PLATFORM) ||
    DEFAULT_PLATFORM;
}

function moduleName(file) {
  return sourceStem(file);
}

// The program's own modules: the file's module and the .zi modules beside it.
// Everything else a build writes, such as Kryon, std and runtime support, is
// a dependency: listed, but loaded and shown only on request.
async function ownModules(file) {
  const names = new Set([moduleName(file)]);
  try {
    for (const entry of await fs.readdir(path.dirname(file))) {
      if (/\.(zi|tsx?)$/.test(entry)) names.add(sourceStem(entry));
    }
  } catch {}
  return names;
}

function ownFile(name, own) {
  return own.has(path.basename(name).replace(/\..*$/, ''));
}

// Own files first, the entry module's before its siblings; then dependencies.
// A build whose files match no own module shows them all as its own.
function splitOwn(entries, file, own, nameOf = (entry) => entry.name) {
  const mine = entries.filter((entry) => ownFile(nameOf(entry), own));
  if (!mine.length) return { mine: entries, dependencies: [] };
  const entry = moduleName(file);
  const first = (item) => path.basename(nameOf(item)).replace(/\..*$/, '') === entry ? 0 : 1;
  mine.sort((left, right) => first(left) - first(right));
  return { mine, dependencies: entries.filter((item) => !mine.includes(item)) };
}

// A dependency file: its name, and LOAD, which reads its text on request.
function dependencyFile(name, load, size) {
  return { name, dependency: true, ...(Number.isSafeInteger(size) ? { size } : {}), load };
}

// Prefer the conventional entry; otherwise a single explicitly exported,
// zero-argument procedure can be selected by its declared source name.
// The compiler validates the selected procedure and its ABI during the build.
function programEntry(source) {
  const lines = source.split(/\r?\n/);
  const exported = [];
  let exportPending = false;
  for (let line = 0; line < lines.length; line++) {
    const text = lines[line];
    if (/^main\s*::\s*\(/.test(text) || /^\s*(?:export\s+)?function\s+main\s*\(/.test(text)) {
      return { name: 'main', line };
    }
    if (/^#program_export(?:\s+"[^"]*")?\s*(?:\/\/.*)?$/.test(text)) {
      exportPending = true;
      continue;
    }
    const native = /^([A-Za-z_]\w*)\s*::\s*\(\s*\)\s*(?:->\s*(?:s32|void)\s*)?(?:\{|$)/.exec(text);
    const typescript = /^export\s+function\s+([A-Za-z_]\w*)\s*\(\s*\)\s*(?::\s*(?:s32|void|number)\s*)?(?:\{|$)/.exec(text);
    if ((native && exportPending) || typescript) {
      exported.push({ name: (native || typescript)[1], line });
    }
    if (text.trim() && !/^\s*(?:\/\/|#)/.test(text)) exportPending = false;
  }
  return exported.length === 1 ? exported[0] : null;
}

function mainLine(source) {
  return programEntry(source)?.line ?? -1;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Programs beside FILE that import it and declare main.
async function importingPrograms(file) {
  const directory = path.dirname(file);
  let entries = [];
  try { entries = await fs.readdir(directory); } catch { return []; }
  const found = [];
  for (const entry of entries.sort()) {
    if (!/\.(zi|tsx?)$/.test(entry) || entry === path.basename(file)) continue;
    try {
      const source = await fs.readFile(path.join(directory, entry), 'utf8');
      if (mainLine(source) >= 0 && importedModules(source).some(target => target.split('/').pop() === moduleName(file))) found.push(entry);
    } catch {}
  }
  return found;
}

function noMainMessage(file, importers = []) {
  const text = `${path.basename(file)} has no main; it's a module. Run a program that imports it`;
  return importers.length ? `${text}, such as ${importers.slice(0, 3).join(', ')}.` : `${text}.`;
}

// Keep the selected module's filename as its identity while the package CLI
// supplies manifest roots, exports, dependencies and local toolchain overrides.
function sourceArgs(file, paths, project = false) {
  const args = project ? ['--project'] : [];
  args.push('--root', path.dirname(file));
  for (const entry of paths) args.push('--module-path', entry);
  return args;
}

function buildArgs(target, file, output, paths, project = false,
  { exe = false, entry = `${moduleName(file)}:main`, nativeArguments = [] } = {}) {
  const args = ['build', `--target=${target}`, ...nativeArguments, ...sourceArgs(file, paths, project)];
  if (exe && target === 'go') args.push('--pkg', 'main');
  if (exe && target !== 'wasm') args.push('--exe');
  if (exe || target === 'wasm') args.push('--entry', entry);
  args.push('-o', output, file);
  return args;
}

function bundleArgs(file, paths, bundle, project = false, entry = `${moduleName(file)}:main`) {
  return ['bundle', ...sourceArgs(file, paths, project),
    '--entry', entry, '-o', bundle, file];
}

function irArgs(file, paths, output, project = false, entry = '', target = 'zx') {
  const args = ['ir', `--target=${target}`, ...sourceArgs(file, paths, project)];
  if (entry) args.push('--entry', entry);
  args.push('-o', output, file);
  return args;
}

async function listFiles(directory, prefix = '') {
  let entries;
  try { entries = await fs.readdir(path.join(directory, prefix), { withFileTypes: true }); }
  catch { return []; }
  const files = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const relative = path.join(prefix, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'target') files.push(...await listFiles(directory, relative));
    } else if (entry.isFile() && entry.name !== 'Cargo.lock') {
      files.push(relative);
    }
  }
  return files.sort((left, right) => rank(left) - rank(right) || left.localeCompare(right));
}

// Put the module's own source first, then headers, then runtime support.
function rank(file) {
  if (/\.(c|cpp|go|rs|py|s)$/.test(file) && !/runtime|ziran_exe_main|ziran_entry/.test(file)) return 0;
  if (/\.(h|hpp)$/.test(file) && !/runtime/.test(file)) return 1;
  return 2;
}

function cut(text, binary) {
  return text.length > VIEW_TEXT_LIMIT ? `${text.slice(0, VIEW_TEXT_LIMIT)}\n… ${text.length - VIEW_TEXT_LIMIT} more characters not shown; the file is ${binary}\n` : text;
}

async function readText(file, limit = VIEW_TEXT_LIMIT) {
  const handle = await fs.open(file, 'r');
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, limit);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, 0);
    let text = buffer.toString('utf8');
    if (size > limit) text += `\n… ${size - limit} more bytes not shown; the full file is ${file}\n`;
    return text;
  } finally { await handle.close(); }
}

async function isBinary(file) {
  const handle = await fs.open(file, 'r');
  try {
    const buffer = Buffer.alloc(8192);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead).includes(0);
  } finally { await handle.close(); }
}

// Text files a build wrote; executables and objects belong to the hex view.
// With the program's FILE, only its own modules are read now; dependency
// files are read when the view asks for them.
async function textFiles(directory, file = '') {
  const names = [];
  for (const name of await listFiles(directory)) {
    if (!(await isBinary(path.join(directory, name)))) names.push(name);
  }
  const { mine, dependencies } = file ? splitOwn(names, file, await ownModules(file), (name) => name) :
    { mine: names, dependencies: [] };
  const files = [];
  for (const name of mine) {
    const open = path.join(directory, name);
    files.push({ name, open, text: await readText(open) });
  }
  for (const name of dependencies) {
    const full = path.join(directory, name);
    files.push({ ...dependencyFile(name, () => readText(full), (await fs.stat(full)).size), open: full });
  }
  return files;
}

async function binaryFile(file, name = path.basename(file)) {
  return { name, open: file, binary: { path: file, size: (await fs.stat(file)).size } };
}

function view(id, label, files) {
  return { id, label, ok: true, message: '', files };
}

function failedView(id, label, message) {
  return { id, label, ok: false, message, files: [] };
}

function problem(result, what) {
  return (result.stderr || result.stdout || result.message || '').trim() ||
    (result.code === null ? `Could not start ${what}` : `${what} exited with ${result.code}`);
}

// Clear a build directory but keep the C object cache between runs.
async function cleanDirectory(directory, keep = ['.objects']) {
  await fs.mkdir(directory, { recursive: true });
  for (const entry of await fs.readdir(directory)) {
    if (!keep.includes(entry)) await fs.rm(path.join(directory, entry), { recursive: true, force: true });
  }
}

// Run COMMAND with one output stream written straight to FILE, so long
// listings are never held in memory; the other stream is kept for messages.
async function runToFile(command, args, cwd, file, stream = 'stdout') {
  observer.listener?.(path.basename(command), args);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const descriptor = fsSync.openSync(file, 'w');
  try {
    return await new Promise((resolve) => {
      const stdio = stream === 'stderr' ? ['ignore', 'pipe', descriptor] : ['ignore', descriptor, 'pipe'];
      const child = spawn(command, args, { cwd, env: safeEnvironment(), stdio, windowsHide: true });
      let message = '';
      (stream === 'stderr' ? child.stdout : child.stderr).on('data', (data) => {
        message = (message + data.toString()).slice(-65536);
      });
      child.on('error', (error) => resolve({ code: null, message: error.message }));
      child.on('close', (code) => resolve({ code, message }));
    });
  } finally { fsSync.closeSync(descriptor); }
}

async function mapLimit(items, limit, task) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await task(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

// The same compiler invocation with `-S -o OUTPUT` in place of `-c`/`-o`.
function assemblyArguments(list, output) {
  const args = [];
  for (let index = 0; index < list.length; index++) {
    if (list[index] === '-c') continue;
    if (list[index] === '-o') { index++; continue; }
    args.push(list[index]);
  }
  args.push('-S', '-o', output);
  return args;
}

function cCompiler(environment = process.env) {
  return `${environment.CC || 'cc'} ${environment.CFLAGS ?? '-O3'}`.trim();
}

// Assembly for each generated C file, compiled with the flags
// `ziran compile-commands` reports for the real build.
async function cAssembly(context) {
  const { command, output, project, cwd, work } = context;
  const list = path.join(work, 'c-compile-commands.json');
  const compiler = cCompiler();
  const listed = await runCommand(command, ['compile-commands', ...(project ? ['--project'] : []),
    '--compiler', compiler, '-o', list, output], cwd);
  if (listed.code !== 0) return failedView('assembly', 'Assembly', problem(listed, 'ziran compile-commands'));
  let entries;
  try { entries = JSON.parse(await fs.readFile(list, 'utf8')); }
  catch (error) { return failedView('assembly', 'Assembly', error.message); }
  const directory = path.join(work, 'c-assembly');
  await fs.rm(directory, { recursive: true, force: true });
  const sources = entries.filter((entry) => /\.c$/.test(entry.file || ''))
    .sort((left, right) => rank(path.basename(left.file)) - rank(path.basename(right.file)) ||
      left.file.localeCompare(right.file));
  const nameOf = (entry) => path.relative(output, path.resolve(entry.directory || cwd, entry.file)).replace(/\.c$/, '.s');
  const compile = async (entry) => {
    const assembly = path.join(directory, nameOf(entry));
    await fs.mkdir(path.dirname(assembly), { recursive: true });
    const list = Array.isArray(entry.arguments) ? entry.arguments : String(entry.command || '').split(/\s+/);
    const [compilerCommand, ...args] = assemblyArguments(list, assembly);
    const result = await runCommand(compilerCommand, args, entry.directory || cwd);
    return result.code === 0 ? readText(assembly) :
      `${compilerCommand} failed:\n${problem(result, compilerCommand)}\n`;
  };
  const { mine, dependencies } = splitOwn(sources, context.file, await ownModules(context.file), nameOf);
  const files = await mapLimit(mine, 4, async (entry) => ({ name: nameOf(entry),
    open: path.join(directory, nameOf(entry)), text: await compile(entry) }));
  for (const entry of dependencies) {
    files.push({ ...dependencyFile(nameOf(entry), () => compile(entry)), open: path.join(directory, nameOf(entry)) });
  }
  return view('assembly', 'Assembly', files);
}

// A Kryon app links its binary through a profile player, not standalone;
// name the project's own matching profile in the message.
function kryonBuildHint(context, want) {
  const profiles = context.kryonProfiles || {};
  let names = Object.keys(profiles).filter((name) => want(profiles[name]));
  if (!names.length) names = Object.keys(profiles);
  return names.length ? `ziran tool kryon build --profile ${names.join(' or ')}` :
    'ziran tool kryon build';
}

function kryonBinaryMessage(context) {
  const app = context.packageName || 'This project';
  return `${app} is a Kryon app: app_context's host_api calls (AppNow, AppService,
` +
    `document and record storage) are provided by a Kryon profile player, so the C target
` +
    `shows generated code and assembly but no standalone binary. Build the linked binary
` +
    `through the project's own profile: ${kryonBuildHint(context, (profile) => profile.codegen === 'c99')}.`;
}

// A plain Wasm build passes no Kryon profile defines; the Wasm subset only
// links host capabilities, so a native-only external is a named error that
// points at the project's own web profile.
const WASM_SUBSET_GAP = /outside the wasm execution subset/;

function kryonWasmMessage(context, compiler) {
  const app = context.packageName || 'This project';
  return `The plain Wasm target compiles ${app} without Kryon's profile defines, and this
` +
    `build's portable code still reaches a native-only libc external that the Wasm
` +
    `subset rejects. ${app} delivers Wasm through its canvas profile:
` +
    `${kryonBuildHint(context, (profile) => profile.backend === 'canvas')}.

${compiler}`;
}

async function buildC(context) {
  const { command, file, output, paths, project, cwd, hasMain, noMain } = context;
  const pipeline = typescriptSource(file) ? await context.pipeline() : null;
  if (pipeline && !pipeline.checked) return failedTarget(context, pipeline.message);
  // A Kryon app answers app_context's host_api calls (AppNow, AppService,
  // document and record storage) from a profile player, so a standalone
  // --exe link has no provider for them and only produces linker spew;
  // skip that attempt and name the project's own link path instead.
  const playerLinked = context.kryonApp && hasMain;
  let exe = null;
  if (hasMain && !playerLinked) exe = await runCommand(command, buildArgs('c', file, output, paths, project, { exe: true, entry: context.entry, nativeArguments: pipeline?.nativeArguments }), cwd, pipeline?.environment);
  if (!exe || exe.code !== 0) {
    await cleanDirectory(output);
    const built = await runCommand(command, buildArgs('c', file, output, paths, project, { nativeArguments: pipeline?.nativeArguments }), cwd, pipeline?.environment);
    if (built.code !== 0) return failedTarget(context, problem(built, 'ziran build'));
  }
  const views = [...await pipelineViews(context), view('generated', 'C', await textFiles(output, file)),
    await cAssembly(context)];
  const program = path.join(output, moduleName(file));
  if (exe?.code === 0 && await exists(program)) {
    views.push(view('binary', 'Binary', [await binaryFile(program)]));
  } else if (playerLinked) {
    views.push(failedView('binary', 'Binary', kryonBinaryMessage(context)));
  } else {
    views.push(failedView('binary', 'Binary', hasMain ? problem(exe, 'ziran build --exe') : noMain));
  }
  return { ok: true, message: '', views };
}

async function buildGo(context) {
  const { command, file, output, paths, project, cwd, hasMain, noMain, work } = context;
  const pipeline = typescriptSource(file) ? await context.pipeline() : null;
  if (pipeline && !pipeline.checked) return failedTarget(context, pipeline.message);
  const name = moduleName(file);
  const built = await runCommand(command, buildArgs('go', file, output, paths, project, { exe: hasMain, entry: context.entry, nativeArguments: pipeline?.nativeArguments }), cwd, pipeline?.environment);
  if (built.code !== 0) return failedTarget(context, problem(built, 'ziran build'));
  const views = [...await pipelineViews(context), view('generated', 'Go', await textFiles(output, file))];
  if (!(await exists(path.join(output, 'go.mod')))) {
    await fs.writeFile(path.join(output, 'go.mod'), 'module ziranrun\n\ngo 1.21\n');
  }
  // -S prints the compiler's Go (Plan 9) assembly for this package.
  const listing = path.join(work, 'go-assembly', `${name}.s`);
  const program = path.join(work, 'go-binary', name);
  await fs.rm(path.dirname(program), { recursive: true, force: true });
  await fs.mkdir(path.dirname(program), { recursive: true });
  const args = ['build', '-buildvcs=false', '-trimpath', '-gcflags=-S', ...(hasMain ? ['-o', program] : []), '.'];
  const compiled = await runToFile('go', args, output, listing, 'stderr');
  if (compiled.code !== 0) {
    let text = '';
    try { text = (await readText(listing, 65536)).trim(); } catch {}
    const message = text || problem(compiled, 'go build');
    views.push(failedView('assembly', 'Assembly', message),
      failedView('binary', 'Binary', message));
    return { ok: true, message: '', views };
  }
  views.push(view('assembly', 'Assembly', [{ name: `${name}.s`, open: listing, text: await readText(listing) }]));
  views.push(hasMain && await exists(program) ?
    view('binary', 'Binary', [await binaryFile(program)]) :
    failedView('binary', 'Binary', noMain));
  return { ok: true, message: '', views };
}

// A .wasm module as WebAssembly text.
async function watText(artifact) {
  const bytes = await fs.readFile(artifact);
  const wabt = await require('wabt')();
  const module = wabt.readWasm(bytes, { readDebugNames: true });
  try {
    module.validate();
    module.generateNames();
    module.applyNames();
    return module.toText({ foldExprs: false, inlineExport: false });
  } finally { module.destroy(); }
}

async function watFile(artifact) {
  const open = artifact.replace(/\.wasm$/, '.wat');
  const text = await watText(artifact);
  await fs.writeFile(open, text);
  return { name: path.basename(open), open, text };
}

async function buildWasm(context) {
  const { command, file, output, paths, project, cwd, hasMain, noMain } = context;
  if (!hasMain) return failedTarget(context, noMain);
  const pipeline = typescriptSource(file) ? await context.pipeline() : null;
  if (pipeline && !pipeline.checked) return failedTarget(context, pipeline.message);
  const name = moduleName(file);
  const artifact = path.join(output, `${name}.wasm`);
  const built = await runCommand(command, buildArgs('wasm', file, artifact, paths, project, { entry: context.entry, nativeArguments: pipeline?.nativeArguments }), cwd, pipeline?.environment);
  if (built.code !== 0) {
    const compiler = problem(built, 'ziran build');
    if (context.kryonApp && WASM_SUBSET_GAP.test(compiler)) {
      return failedTarget(context, kryonWasmMessage(context, compiler));
    }
    return failedTarget(context, compiler);
  }
  return { ok: true, message: '', views: [...await pipelineViews(context),
    view('text', 'WAT', [await watFile(artifact)]),
    view('binary', 'Binary', [await binaryFile(artifact)]),
  ] };
}

// The checked program's .zir files. A program is checked from its main; a
// module without one is checked as it is.
async function checkedProgram(context, directory) {
  const { command, file, paths, project, cwd, hasMain } = context;
  const entry = hasMain ? context.entry : '';
  await fs.rm(directory, { recursive: true, force: true });
  const args = irArgs(file, paths, directory, project, entry, context.frontend);
  args.splice(1, 0, ...(context.nativeArguments || []));
  const saved = await runCommand(command, args, cwd, context.environment);
  if (saved.code !== 0) throw new Error(`checked IR: ${problem(saved, 'ziran ir')}`);
  const input = path.join(directory, `${moduleName(file)}.zir`);
  if (!(await exists(input))) throw new Error(`checked IR: ziran ir wrote no ${path.basename(input)}`);
  return { entry, input, names: (await listFiles(directory)).filter((name) => name.endsWith('.zir')) };
}

async function toolStep(tool, label, stage, args, cwd) {
  const result = await runCommand(tool, args, cwd);
  if (result.code !== 0) throw new Error(`${stage}: ${problem(result, label)}`);
}

function missingTools(names) {
  const missing = names.join(' and ');
  const plural = names.length > 1;
  return `${missing} ${plural ? 'were' : 'was'} not found beside the ziran command or in a Ziran checkout; build ${plural ? 'them' : 'it'} there with \`make\`.`;
}

// The direct-assembly tools: zi2zx lowers checked ZIR to LIR and linked ZX
// and lists verified ZX; zx2native lowers ZX to its map and ELF. Each is
// found on its own; old tool names are not fallbacks.
async function nativeTools(command, file, folders) {
  const zx2native = await ziranTool(command, 'zx2native', file, folders);
  // One checkout's tools agree on the ZX revision; prefer those beside zx2native.
  const beside = async (name) => {
    const candidate = zx2native && path.join(path.dirname(zx2native), name);
    return candidate && await executable(candidate) ? candidate : ziranTool(command, name, file, folders);
  };
  return { zi2zx: await beside('zi2zx'), zx2native, zx2wasm: await beside('zx2wasm') };
}

// Every platform the toolchain lists, with the one `ziran.previewPlatform`
// selects: { list, platform, tools }.
async function platformChoice(command, file, folders, vscode) {
  const tools = await nativeTools(command, file, folders);
  const list = await platformList({ command, zx2native: tools.zx2native, zx2wasm: tools.zx2wasm });
  return { list, platform: selectedPlatform(list, configuredPlatform(file, vscode)), tools };
}

// Directories a module's source can be in: beside the program, the module
// paths, and the project's module roots.
async function sourceRoots(context) {
  const roots = [path.dirname(context.file), ...context.paths.map((entry) => entry.replace(/^[A-Za-z_][\w-]*=/, ''))];
  if (context.project) {
    const manifest = await readManifest(context.cwd);
    const declared = Array.isArray(manifest?.package?.module_roots) ? manifest.package.module_roots : [];
    for (const entry of declared) roots.push(path.resolve(context.cwd, entry));
  }
  return [...new Set(roots)];
}

// Resolve the real frontend suffix, including native TS/TSX modules.
async function ownSource(file, module) {
  for (const suffix of ['.zi', '.ts', '.tsx']) {
    const candidate = path.join(path.dirname(file), module + suffix);
    if (await exists(candidate)) return candidate;
  }
  return null;
}
async function findSource(module, roots) {
  for (const root of roots) {
    const stem = module.startsWith('std_') && path.basename(root) === 'std' ? module.slice(4) : module;
    const found = await ownSource(path.join(root, '_'), stem);
    if (found) return { path: found };
  }
  return null;
}

// The Source stage: the program's own modules, then the sources of the modules
// it imports, read only when picked. The checked build's module map names the
// file behind every import, including the std and package modules the ZIR
// stage lists; the module paths cover the rest. When the check fails, what
// the program and its own modules import still lists.
async function projectModuleMap(context) {
  if (!context.project) return null;
  try { return await fs.readFile(path.join(context.cwd, 'build', '.ziran', 'module-map.tsv'), 'utf8'); }
  catch { return null; }
}

// The map's records, keyed the way the checked build names modules: the
// project's own modules plainly (`geometry`), others prefixed (`std_math`,
// `kryon__geometry`), plus their package paths for the file tree. Root names in the compiler map
// identify the current checkout, which can itself be a library package.
function moduleMap(text, rootPackage) {
  const sources = new Map();
  const imports = new Map();
  const labels = new Map();
  for (const line of text.split(/\r?\n/)) {
    const fields = line.split('\t');
    if (fields[0] === 'M' && fields.length >= 4) {
      const name = fields[1] === 'root' ? fields[2] : `${fields[1]}${fields[1] === 'std' ? '_' : '__'}${fields[2]}`;
      sources.set(name, fields[3]);
      const owner = fields[1] === 'root' ? rootPackage : fields[1];
      if (owner) labels.set(name, `${owner}/${fields[2]}`);
    } else if (fields[0] === 'D' && fields.length >= 5 && fields[1] === 'root' && !imports.has(fields[2])) {
      imports.set(fields[2], fields[3] === 'root' ? fields[4] : `${fields[3]}${fields[3] === 'std' ? '_' : '__'}${fields[4]}`);
    }
  }
  for (const [visible, name] of imports) if (visible.includes('/')) labels.set(name, visible);
  return { sources, imports, labels };
}

function moduleLabel(module, map, context) {
  const mapped = map.labels.get(module);
  if (mapped) return mapped;
  for (const entry of context.paths) {
    const match = /^([A-Za-z_][\w-]*)=/.exec(entry);
    if (!match) continue;
    const prefix = `${match[1].replace(/-/g, '_')}__`;
    if (module.startsWith(prefix)) return `${match[1]}/${module.slice(prefix.length)}`;
  }
  return module.startsWith('std_') ? `std/${module.slice(4)}` : null;
}

// The modules a source imports, as written: `helper`, `std/text`,
// `kryon/geometry`.
function importedModules(source) {
  const names = [];
  const pattern = /^[ \t]*(?:using[ \t]+)?(?:[A-Za-z_]\w*[ \t]*::[ \t]*)?#import[ \t]+"([^"]+)"/gm;
  for (const match of source.matchAll(pattern)) if (!names.includes(match[1])) names.push(match[1]);
  for (const match of source.matchAll(/\bfrom\s*["']([^"']+)["']/g)) {
    if (!names.includes(match[1])) names.push(match[1]);
  }
  return names;
}

// The modules FILE's imports reach: the own modules beside it, following
// imports between them, and every dependency import's text, breadth-first.
async function importedTargets(file, own) {
  const ownFound = [];
  const dependencies = [];
  const queued = new Set([moduleName(file)]);
  const pending = [file];
  while (pending.length) {
    let source = '';
    try { source = await fs.readFile(pending.shift(), 'utf8'); } catch { continue; }
    for (const target of importedModules(source)) {
      const module = target.includes('/') ? '' : target;
      if (module && own.has(module)) {
        if (!queued.has(module)) {
          queued.add(module);
          ownFound.push(module);
          const resolved = await ownSource(file, module);
          if (resolved) pending.push(resolved);
        }
        continue;
      }
      if (!dependencies.includes(target)) dependencies.push(target);
    }
  }
  return { own: ownFound, dependencies };
}

async function sourceView(context, names) {
  const { file } = context;
  const own = await ownModules(file);
  const map = moduleMap(await projectModuleMap(context) || '', context.packageName);
  const roots = await sourceRoots(context);
  const files = [{ name: path.basename(file), open: file, text: await readText(file) }];
  const dependencies = [];
  const listed = new Set([path.basename(file)]);
  const addOwn = async (module) => {
    try {
      const resolved = await ownSource(file, module);
      if (!resolved) return;
      files.push({ name: path.basename(resolved), open: resolved, text: await readText(resolved) });
      listed.add(module);
    } catch {}
  };
  // The checked name behind a module name or an import's `std/text` text.
  const checkedName = (target) => map.imports.get(target) ?? (target.includes('/')
    ? (/^std\//.test(target) ? `std_${target.slice(4)}` : target.slice(target.indexOf('/') + 1)) : target);
  // The file behind a checked module: the map's exact record, else a search
  // of the module paths.
  const locate = async (module) => {
    const mapped = map.sources.get(module);
    if (mapped) return path.isAbsolute(mapped) ? mapped : path.join(context.cwd, mapped);
    const packageFile = moduleSource(module, null, context.paths, fsSync.existsSync);
    if (packageFile) return packageFile;
    const found = await findSource(module, roots);
    return found ? found.path : null;
  };
  const addDependency = async (module) => {
    const resolved = await locate(module);
    if (!resolved) return;
    let name = `${moduleLabel(module, map, context) || sourceStem(resolved)}${path.extname(resolved)}`;
    if (listed.has(name)) name = `${module}${path.extname(resolved)}`;
    if (listed.has(name)) return;
    listed.add(name);
    let size;
    try { size = (await fs.stat(resolved)).size; } catch {}
    dependencies.push({ ...dependencyFile(name, () => readText(resolved), size), open: resolved });
  };
  const checked = names.map((name) => name.replace(/\.zir$/, '')).filter((name) => name !== moduleName(file));
  const fallback = checked.length ? null : await importedTargets(file, own);
  const ownNames = (fallback ? fallback.own : checked.filter((module) => own.has(module))).sort();
  const otherNames = (fallback ? fallback.dependencies.map(checkedName)
    : checked.filter((module) => !own.has(module))).sort();
  for (const module of ownNames) {
    if (module !== moduleName(file) && !listed.has(module)) await addOwn(module);
  }
  for (const module of otherNames) await addDependency(module);
  return view('source', 'Source', [...files, ...dependencies]);
}

// The ZIR stage: `ziran inspect` listings of the checked modules.
async function zirView(context, directory, names) {
  const { command, file, cwd, output } = context;
  // The tool of the toolchain that wrote the ZIR, which a project may pin.
  let tool;
  if (context.project) {
    const located = await runCommand(command, ['pkg', 'path', 'ziran'], cwd);
    if (located.code !== 0) throw new Error(`ZIR inspector: ${problem(located, 'ziran pkg path ziran')}`);
    const root = located.stdout.trim().split(/\r?\n/).at(-1);
    if (!root || !path.isAbsolute(root)) throw new Error('ZIR inspector: pinned toolchain path is missing');
    tool = path.join(root, 'build', 'bin', 'zi-inspect');
    if (!await executable(tool)) {
      const built = await runCommand('make', ['-C', root, '-j1', 'build/bin/zi-inspect', 'BUILD_DIR=build'], cwd);
      if (built.code !== 0 || !await executable(tool)) {
        throw new Error(`ZIR inspector: ${problem(built, 'build pinned zi-inspect')}`);
      }
    }
  } else {
    tool = context.typeScriptTools?.inspect || await ziranTool(command, 'zi-inspect', file, context.folders);
  }
  const listingOf = name => path.join(output, 'zir', `${name}.txt`);
  const inspect = async (name) => {
    const listing = listingOf(name);
    const inspected = await runToFile(tool || command,
      [...(tool ? [] : ['inspect']), path.join(directory, name)], cwd, listing);
    if (inspected.code !== 0) throw new Error(`ZIR listing: ${problem(inspected, 'ziran inspect')}`);
    return readText(listing);
  };
  const { mine, dependencies } = splitOwn(names, file, await ownModules(file), (name) => name);
  const files = [];
  for (const name of mine) files.push({ name, open: listingOf(name), zir: path.join(directory, name), text: await inspect(name) });
  for (const name of dependencies) {
    const open = path.join(directory, name);
    files.push({ ...dependencyFile(name, () => inspect(name).catch((error) => error.message),
      (await fs.stat(open)).size), open: listingOf(name), zir: open });
  }
  return view('zir', 'ZIR', files);
}

async function failedTarget(context, message) {
  if (!typescriptSource(context.file)) return { ok: false, message, views: [] };
  const views = await pipelineViews(context);
  for (const [id, label] of stagesOf(context.target, context.platform, context.file).slice(views.length)) {
    views.push(failedView(id, label, message));
  }
  return { ok: true, message: '', views };
}

async function typeScriptTools(context) {
  const { command, file, cwd, folders, project } = context;
  const pinned = project && process.env.ZIRAN_ARTIFACT_CURRENT_TOOLCHAIN !== '1';
  let root;
  if (pinned) {
    const located = await runCommand(command, ['pkg', 'path', 'ziran'], cwd);
    if (located.code !== 0) throw new Error(`ts2zi.tool: ${problem(located, 'ziran pkg path ziran')}`);
    root = located.stdout.trim().split(/\r?\n/).at(-1);
  }
  const find = name => pinned ? Promise.resolve(path.join(root, 'build', 'bin', name)) :
    ziranTool(command, name, file, folders, true);
  const [converter, checker, api, inspect, lower] = await Promise.all(['ts2zi', 'zi2zir', 'zi-api', 'zi-inspect', 'zi2zx'].map(find));
  for (const [name, tool] of [['ts2zi', converter], ['zi2zir', checker], ['zi-api', api]]) {
    if (!tool || !await executable(tool)) {
      throw new Error(`ts2zi.tool: ${name} was not found in the ${pinned ? 'project’s pinned' : 'selected'} Ziran toolchain`);
    }
  }
  return { converter, checker, api, inspect, lower, std: root ? path.join(root, 'std') : commandStd(api) };
}

async function typeScriptImport(context, tools, directory, baseline, configuration, environment) {
  const { file, cwd, paths, frontend = 'zx' } = context;
  const root = path.dirname(file);
  const args = ['--out', directory, '--check-tool', tools.checker,
    '--native-globals', baseline, '--api-tool', tools.api,
    '--native-target', frontend, '--module-path', root,
    ...configuration, ...paths.flatMap(modulePath => ['--module-path', modulePath]),
    ...(context.typeScriptSources || [file])];
  const result = await runCommand(tools.converter, args, cwd, environment);
  if (result.code !== 0) {
    const error = new Error(`ts2zi: ${problem(result, 'ts2zi')}`);
    error.diagnostics = await conversionDiagnostics(`${result.stderr}\n${result.stdout}`, cwd, file);
    throw error;
  }
  if (!await exists(path.join(directory, 'sources.map'))) throw new Error('ts2zi.output: missing sources.map');
}

// The generated leaf identifies a checked context. Conversion uses that
// context's authored roots and options, not the editor's projected declarations.
async function typeScriptConfiguration(context) {
  const { cwd, file, frontend = 'zx', typeScriptContexts = {}, platform } = context;
  if (!Object.keys(typeScriptContexts).length) {
    const config = path.join(cwd, 'tsconfig.json');
    return { configuration: await exists(config) ? ['--project', config] : ['--root', path.dirname(file)],
      nativeArguments: [] };
  }
  const directory = path.join(cwd, 'build', '.ziran', 'types');
  const index = JSON.parse(await fs.readFile(path.join(directory, 'manifest.json'), 'utf8'));
  if (index.schema_version !== 2 || !Array.isArray(index.contexts)) {
    throw new Error('ts2zi.context: named TypeScript check contexts are missing; run Check to generate them');
  }
  const source = path.resolve(file);
  const owned = Object.entries(typeScriptContexts).filter(([, declaration]) =>
    declaration.sources?.some(entry => path.resolve(cwd, entry) === source)).map(([name]) => name);
  const candidates = [];
  for (const row of index.contexts) {
    const declaration = typeScriptContexts[row.name];
    if (!declaration || row.target !== frontend || (owned.length && !owned.includes(row.name))) continue;
    const relative = entry => {
      if (typeof entry !== 'string' || path.isAbsolute(entry)) throw new Error('ts2zi.context: expected a relative context path');
      const file = path.resolve(directory, entry);
      if (!file.startsWith(directory + path.sep)) throw new Error('ts2zi.context: path leaves its binding directory');
      return file;
    };
    const config = relative(row.config);
    const nativeManifest = relative(row.manifest);
    const project = JSON.parse(await fs.readFile(config, 'utf8'));
    if (row.target !== declaration.target || row.target_os !== declaration.target_os ||
        row.target_cpu !== declaration.target_cpu ||
        JSON.stringify([...(row.defines || [])].sort()) !== JSON.stringify([...(declaration.defines || [])].sort())) {
      throw new Error(`ts2zi.context: ${row.name} is stale; run Check to regenerate its bindings`);
    }
    const bindings = JSON.parse(await fs.readFile(nativeManifest, 'utf8'));
    if (bindings.schema_version !== 1 || !Array.isArray(bindings.declarations)) throw new Error(`ts2zi.context: ${row.name} has no checked source graph`);
    const sources = [...new Set([...project.files.map(entry => path.resolve(path.dirname(config), entry)),
      ...bindings.declarations.map(entry => entry.source)].filter(typescriptSource))];
    if (!sources.includes(source)) continue;
    candidates.push({ row, sources: [...new Set([...declaration.sources.map(entry => path.resolve(cwd, entry)), source])] });
  }
  // Shared dependencies may occur in several contexts. The selected platform
  // disambiguates them; an explicitly owned entry keeps its declared contract.
  let selected = candidates;
  if (candidates.length > 1 && platform) {
    const cpu = { x86_64: 'x64', aarch64: 'arm64', armv7: 'armv7', wasm32: 'wasm32' }[platform.arch];
    selected = candidates.filter(({ row }) => row.target_os === platform.os && row.target_cpu === cpu);
  }
  if (selected.length !== 1) {
    const names = selected.map(({ row }) => row.name).join(', ');
    throw new Error(`ts2zi.context: ${path.relative(cwd, file)} requires one checked ${frontend} context${names ? `; matching contexts: ${names}` : ''}`);
  }
  const { row, sources } = selected[0];
  const authored = path.join(cwd, 'tsconfig.json');
  return { configuration: [...await exists(authored) ? ['--project', authored] : ['--root', path.dirname(file)],
    '--native-context'], sources, nativeArguments: [
    '--target-os', row.target_os, '--target-cpu', row.target_cpu,
    ...(row.defines || []).flatMap(define => ['--define', define]),
  ] };
}

async function prepareTypeScript(context, directory) {
  const { command, file, cwd, project } = context;
  const tools = await typeScriptTools(context);
  const { configuration, nativeArguments, sources } = await typeScriptConfiguration(context);
  const std = process.env.ZIRAN_STD || tools.std;
  if (!std) throw new Error('ts2zi.native.api: cannot locate the toolchain’s standard library');
  const declarations = path.join(path.dirname(directory), 'api');
  const args = ['--typescript', '--out', declarations, '--target', context.frontend || 'zx',
    ...nativeArguments, '--root', std, path.join(std, 'option.zi')];
  const settings = { ZIRAN_FRONTEND_CACHE: '0', ZIRAN_PROFILE: '' };
  if (project) {
    // Resolve the package map without turning the standard-library baseline
    // into a request for every TypeScript implementation in the project.
    const resolved = await runCommand(command, ['api', '--project', '--typescript-inputs',
      '--root', std, path.join(std, 'option.zi')], cwd, settings);
    if (resolved.code !== 0) throw new Error(`ts2zi.native.api: ${problem(resolved, 'zi-api')}`);
    const map = path.join(cwd, 'build', '.ziran', 'module-map.tsv');
    settings.ZIRAN_PACKAGE_MAP = path.join(path.dirname(directory), 'module-map.tsv');
    await fs.copyFile(map, settings.ZIRAN_PACKAGE_MAP);
  }
  const result = await runCommand(tools.api, args, cwd, settings);
  if (result.code !== 0) throw new Error(`ts2zi.native.api: ${problem(result, 'zi-api')}`);
  await typeScriptImport({ ...context, typeScriptSources: sources }, tools, directory, path.join(declarations, 'native.d.ts'),
    [...configuration, ...nativeArguments], settings);
  const files = (await textFiles(directory, file)).filter(item => item.name.endsWith('.zi'));
  if (!files.length) throw new Error('ts2zi.output: missing generated Ziran modules');
  const lines = (await fs.readFile(path.join(directory, 'sources.map'), 'utf8')).split('\n');
  const comparisons = [];
  if (lines[0] === 'ts2zi-sources-v2') {
    const outputs = new Map(files.map(item => [item.name, item.open]));
    for (let i = 1; i + 2 < lines.length; i += 3) {
      const left = Buffer.from(lines[i], 'hex').toString('utf8');
      const name = Buffer.from(lines[i + 1], 'hex').toString('utf8');
      if (path.isAbsolute(left) && outputs.has(name)) {
        comparisons.push({ name, left, right: outputs.get(name), label: 'Diff against authored TS' });
      }
    }
  }
  return { directory, tools, nativeArguments, view: { ...view(...IMPORT_STAGE, files), comparisons } };
}

function compareFiles(current, previous, label, kind, command) {
  const fileOf = item => kind === 'ZIR' ? item.zir : item.open;
  const before = new Map(previous.map(item => [item.name, fileOf(item)]));
  current.comparisons = current.files.filter(item => fileOf(item) && before.get(item.name)).map(item => ({
    name: item.name, left: before.get(item.name), right: fileOf(item), label, kind, command,
  }));
}

async function buildTypeScript(context) {
  const { command, file, folders, output, hasMain, noMain } = context;
  const pipeline = await context.pipeline();
  const views = await pipelineViews(context);
  const sharedCount = views.length;
  const finish = message => {
    for (const stage of TYPESCRIPT_STAGES.slice(views.length - sharedCount)) {
      views.push(failedView(...stage, message));
    }
    return { ok: true, message: '', views };
  };
  if (!pipeline.checked) return finish(pipeline.message);
  if (!hasMain) return finish(noMain);
  const exporter = await ziranTool(command, 'zi2ts', file, folders, true);
  if (!exporter) return finish(missingTools(['zi2ts']));
  const source = path.join(output, `${moduleName(file)}.ts`);
  const { input, entry } = pipeline.checked;
  try {
    await toolStep(exporter, 'zi2ts', 'TS export', ['--root', path.dirname(input), '--entry', entry, '-o', source, input], output);
    const generated = view(...TYPESCRIPT_STAGES[0], [{ name: path.basename(source), open: source, text: await readText(source) }]);
    if (typescriptSource(file)) generated.comparisons = [{ name: path.basename(source), left: file, right: source,
      label: 'Diff against authored TS' }];
    views.push(generated);

    const imported = path.join(output, 'reimported');
    const roundTrip = { ...context, file: source, command: path.join(path.dirname(exporter), 'ziran'), cwd: output,
      project: false, paths: [], frontend: 'zx' };
    const result = await prepareTypeScript(roundTrip, imported);
    const reimported = view(...TYPESCRIPT_STAGES[1], result.view.files);
    const previous = views.find(item => item.id === (typescriptSource(file) ? 'converted' : 'source'));
    compareFiles(reimported, previous.files, 'Diff against original Ziran');
    views.push(reimported);

    const directory = path.join(output, 'rechecked');
    const returnedEntry = result.view.files.find(item => moduleName(item.name) === moduleName(source));
    const entrySource = returnedEntry ? await readText(returnedEntry.open) : '';
    const newEntry = programEntry(entrySource);
    roundTrip.hasMain = Boolean(newEntry);
    roundTrip.entry = newEntry ? `${moduleName(source)}:${newEntry.name}` : '';
    roundTrip.typeScriptTools = result.tools;
    roundTrip.environment = { ZIRAN_CONVERTED_SOURCES: path.join(imported, 'sources.map') };
    const checked = await checkedProgram(roundTrip, directory);
    const rechecked = { ...await zirView(roundTrip, directory, checked.names), id: TYPESCRIPT_STAGES[2][0] };
    compareFiles(rechecked, views.find(item => item.id === 'zir').files, 'Diff against original ZIR', 'ZIR', roundTrip.command);
    views.push(rechecked);
    return finish('');
  } catch (error) {
    const result = finish(error.message);
    const failed = result.views.find(item => !item.ok && TYPESCRIPT_STAGES.some(([id]) => id === item.id));
    if (failed && error.diagnostics) failed.diagnostics = error.diagnostics;
    return result;
  }
}

// The stages every target shares, built once for all enabled targets:
// CONTEXT.stages is the chain they need, and each step runs only for a stage
// in it. The stage that fails and those after it show its reason.
async function buildPipeline(context) {
  const { file, output, hasMain, noMain } = context;
  const wanted = context.stages;
  const views = [];
  let checked, environment;
  const finish = (message, zx = null) => {
    for (const id of wanted.slice(views.length)) {
      views.push(failedView(id, sourceChain(file).find(([item]) => item === id)[1], message));
    }
    return { views, zx, message, checked, environment, nativeArguments: context.nativeArguments };
  };
  const at = (name) => path.join(output, name);
  await cleanDirectory(output, []);
  if (typescriptSource(file)) {
    views.push(await sourceView(context, []));
    try {
      const prepared = await prepareTypeScript(context, at('generated'));
      environment = { ZIRAN_CONVERTED_SOURCES: path.join(prepared.directory, 'sources.map') };
      context.typeScriptTools = prepared.tools;
      context.nativeArguments = prepared.nativeArguments;
      views.push(prepared.view);
    } catch (error) {
      const failed = failedView(...IMPORT_STAGE, error.message);
      if (error.diagnostics) failed.diagnostics = error.diagnostics;
      views.push(failed);
      return finish(`Generated .zi: ${error.message}`);
    }
  }
  try {
    checked = await checkedProgram({ ...context, environment }, at('checked'));
  } catch (error) {
    if (!views.length) views.push(await sourceView(context, []));
    return finish(error.message);
  }
  views[0] = await sourceView(context, checked.names);
  try { views.push(await zirView(context, path.dirname(checked.input), checked.names)); }
  catch (error) { return finish(error.message); }
  if (!wanted.includes('lowered')) return finish('');
  if (!hasMain) return finish(noMain);
  const zi2zx = context.typeScriptTools?.lower || (await nativeTools(context.command, file, context.folders)).zi2zx;
  if (!zi2zx) return finish(missingTools(['zi2zx']));
  try {
    const args = ['--root', path.dirname(checked.input), '--entry', checked.entry];
    const zx = at('final.zx');
    await toolStep(zi2zx, 'zi2zx', 'lowered instruction listing', [...args,
      '--emit', 'lir', '-o', at('lowered.lir'), checked.input], output);
    views.push(view('lowered', 'LIR', [{ name: 'lowered.lir', open: at('lowered.lir'), text: await readText(at('lowered.lir')) }]));
    await toolStep(zi2zx, 'zi2zx', 'optimization counters', [...args, '--opt',
      '--emit', 'opt-report', '-o', at('optimization.json'), checked.input], output);
    await toolStep(zi2zx, 'zi2zx', 'linked ZX instructions', [...args, '--emit', 'zx', '-o', zx, checked.input], output);
    await toolStep(zi2zx, 'zi2zx', 'verified ZX instruction listing',
      ['--emit', 'lir', '-o', at('optimized.lir'), zx], output);
    views.push(view('optimized', 'Optimized', [
      { name: 'optimized.lir', open: at('optimized.lir'), text: await readText(at('optimized.lir')) },
      { name: 'optimization.json', open: at('optimization.json'), text: await readText(at('optimization.json')) }]));
    views.push(view('zx', 'ZX', [await binaryFile(zx)]));
    return finish('', zx);
  } catch (error) {
    return finish(error.message);
  }
}

// Each target's own copy of the shared stages it shows.
async function pipelineViews(context) {
  const { views } = await context.pipeline();
  const shown = stagesOf(context.target, null, context.file).map(([id]) => id);
  return views.filter((item) => shown.includes(item.id)).map((item) => ({ ...item, files: item.files.map((file) =>
    file.binary ? { ...file, binary: { ...file.binary } } : { ...file }) }));
}

// The direct native backend on CONTEXT.platform: zx2native lowers the
// pipeline's ZX to the platform's map and ELF or PE, whose Assembly lists the
// whole file and whose Binary shows its bytes; for Wasm, zx2wasm lowers it to
// a module shown as WAT and bytes. A platform the toolchain lists as a gap
// shows that gap on its own stages.
async function buildNative(context) {
  const { command, file, output, hasMain, noMain } = context;
  if (!hasMain) return failedTarget(context, noMain);
  const platform = context.platform || { id: DEFAULT_PLATFORM, label: 'Linux x86-64', arch: 'x86_64', os: 'linux',
    format: 'elf', emit: 'elf', gap: '' };
  const tools = await nativeTools(command, file, context.folders);
  const lowerer = platform.format === 'wasm' ? 'zx2wasm' : 'zx2native';
  const missing = [tools.zi2zx ? '' : 'zi2zx', tools[lowerer] ? '' : lowerer].filter(Boolean);
  if (missing.length) return failedTarget(context, missingTools(missing));
  const views = await pipelineViews(context);
  const own = platformStages(platform);
  const failed = (message) => ({ ok: true, message: '', views: [...views, ...own.map(([id, label]) => failedView(id, label, message))] });
  const { zx, message } = await context.pipeline();
  if (!zx) return failed(message);
  const at = (name) => path.join(output, name);
  try {
    const built = await platformArtifact(platform, zx, output, 'final', tools, runCommand);
    if (built.problem) return failed(built.problem);
    if (platform.format === 'wasm') {
      views.push(view('text', 'WAT', [await watFile(built.file)]),
        view('binary', 'Binary', [await binaryFile(built.file)]));
      return { ok: true, message: '', views };
    }
    await toolStep(tools.zx2native, 'zx2native', 'final native map', ['--target', platform.arch, '--platform', platform.os,
      '--emit', 'map', '-o', at('final.map.json'), zx], output);
    const map = JSON.parse(await fs.readFile(at('final.map.json'), 'utf8'));
    const listing = await binaryListing(built.file, map, await ownModules(file), output);
    const binary = await binaryFile(built.file);
    binary.binary.regions = listing.regions;
    binary.binary.filterLabel = listing.filterLabel;
    await fs.writeFile(at('final.disasm'), listing.text);
    views.push(view('assembly', 'Assembly', [{ name: 'final.disasm', open: at('final.disasm'), text: cut(listing.text, built.file),
      filtered: cut(listing.program, built.file), filterLabel: listing.filterLabel }]),
    view('binary', 'Binary', [binary]));
  } catch (error) {
    return failed(error.message);
  }
  return { ok: true, message: '', views };
}

// Any other source generator: the shared stages up to ZIR, then the generated source.
async function buildSource(context, target) {
  const { command, file, output, paths, project, cwd } = context;
  const built = await runCommand(command, buildArgs(target, file, output, paths, project), cwd);
  if (built.code !== 0) return { ok: false, message: problem(built, 'ziran build'), views: [] };
  const label = TARGETS.find((item) => item.id === target)?.label || target;
  return { ok: true, message: '', views: [...await pipelineViews(context),
    view('generated', label, await textFiles(output, file))] };
}

const BUILDERS = { c: buildC, go: buildGo, wasm: buildWasm, native: buildNative, typescript: buildTypeScript };

async function targetContext(command, file, output, paths, options = {}) {
  const project = await packageRoot(file);
  let declaration;
  try { declaration = programEntry(await fs.readFile(file, 'utf8')); } catch {}
  const entry = options.entry || (declaration ? `${moduleName(file)}:${declaration.name}` : '');
  let hasMain = options.hasMain;
  if (hasMain === undefined) hasMain = Boolean(entry);
  const noMain = options.noMain || noMainMessage(file, hasMain ? [] : await importingPrograms(file));
  const manifest = project ? await readManifest(project) : null;
  return { command, file, output, paths, project: Boolean(project),
    cwd: project || path.dirname(file), packageName: manifest?.package?.name,
    kryonApp: manifest?.package?.tool === 'kryon',
    kryonProfiles: manifest?.tool?.kryon?.profiles || {},
    typeScriptContexts: manifest?.typescript?.contexts || {}, platform: options.platform || null,
    hasMain, entry, noMain, folders: options.folders || [] };
}

// C, Go and portable code freeze different compile-time branches into ZIR.
// Share a pipeline only between targets that use the same frontend contract.
function startPipeline(command, file, directory, paths, options = {}) {
  const frontendOf = (target) => target === 'c' || target === 'go' ? target : 'zx';
  const pipelines = new Map();
  return (target) => {
    const frontend = frontendOf(target);
    if (!pipelines.has(frontend)) {
      const targets = (options.targets || [target]).filter((item) => frontendOf(item) === frontend);
      pipelines.set(frontend, targetContext(command, file, path.join(directory, frontend), paths, options)
        .then((context) => buildPipeline({ ...context, frontend, stages: chainFor(targets, file) })));
    }
    return pipelines.get(frontend);
  };
}

// Build FILE for TARGET under WORKDIRECTORY and return its views: the shared
// stages, then the target's generated code, assembly and binary. OPTIONS.pipeline
// is a shared startPipeline result; without one the target builds its own.
async function buildTarget(command, target, file, workDirectory, paths, options = {}) {
  const output = path.join(workDirectory, target);
  const work = path.join(workDirectory, `${target}.inspect`);
  await cleanDirectory(output);
  await fs.mkdir(work, { recursive: true });
  const context = { ...await targetContext(command, file, output, paths, options), work, target,
    platform: options.platform || null };
  const pipeline = options.pipeline || startPipeline(command, file,
    path.join(workDirectory, `${target}.pipeline`), paths, { ...context, targets: [target] });
  context.pipeline = () => pipeline(target);
  try {
    const builder = BUILDERS[target];
    const result = builder ? await builder(context) : await buildSource(context, target);
    const names = moduleMap(await projectModuleMap(context) || '', context.packageName);
    // The table, not the builder, decides the tabs and their order.
    const order = stagesOf(target, target === 'native' ? options.platform : null, file);
    const views = order.map(([id, label]) => {
      const found = result.views.find((item) => item.id === id);
      return found && { ...found, label, files: found.files.map((file) => {
        const extension = path.extname(file.name);
        const name = file.dependency && moduleLabel(file.name.slice(0, -extension.length), names, context);
        return name ? { ...file, name: name + extension } : file;
      }) };
    }).filter(Boolean);
    return { id: target, ...result, views };
  } catch (error) {
    return { id: target, ok: false, message: error.message, views: [] };
  }
}

module.exports = {
  DEFAULT_TARGETS, TARGETS, assemblyArguments, buildArgs, buildTarget, bundleArgs, cCompiler,
  chainFor, commandStd, configuredPlatform, enabledTargets, nativeTools, platformChoice, importedPackages, importingPrograms, irArgs, listFiles, mainLine, programEntry, readText, binaryFile, runCommand, runToFile,
  modulePaths, noMainMessage, ownModules, packageModulePaths, packageRoot, sourceArgs, splitOwn, typescriptSource,
  observeCommands, stagesOf, startPipeline, ziranCommand, ziranTool };

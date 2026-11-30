const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { pipeline } = require('node:stream');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8', '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4', '.flac': 'audio/flac',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
};

// Bounds the head read that splices the frame style into the generated page,
// so multi-megabyte HTML builds stream without being buffered whole.
const HEAD_BYTES = 64 * 1024;

// Generated runtime files are served from the build directory over loopback
// HTTP instead of being embedded into the opaque iframe: the iframe cannot
// use VSCode's resource service worker, but it can load a same-origin page
// whose relative URLs, streamed assets and wasm instantiation keep working.
// One build directory is active at a time; every response is no-store so a
// save cannot reuse cached bytes. Requests are resolved against the active
// directory and rejected when they or symlinks escape it.
async function startPreviewServer(port = 0) {
  const state = { active: null, port: 0, hosts: new Set() };
  const server = http.createServer((request, response) => {
    serve(state, request, response).catch(() => fail(response, 500, 'Preview server error'));
  });
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => { server.removeListener('error', reject); resolve(); });
    });
  } catch (error) {
    try { server.close(); } catch {}
    throw error;
  }
  state.port = server.address().port;
  let version = 0;
  return {
    port: state.port,
    // Opt in the exact forwarded Host authority (asExternalUri's) so the
    // loopback build can also be opened through VS Code port forwarding.
    allowHost(host) { state.hosts.add(String(host).trim().toLowerCase()); },
    // Point the loopback at one build directory and hand back a path whose
    // new version query makes the frame reload from disk on assignment.
    async show(artifact) {
      const file = path.resolve(artifact);
      const root = path.dirname(file);
      const realRoot = await fs.realpath(root);
      const real = await fs.realpath(file);
      if (!(await fs.stat(real)).isFile()) throw new Error('Preview artifact must be a regular file');
      const inside = path.relative(realRoot, real);
      if (!inside || inside.startsWith('..') || path.isAbsolute(inside))
        throw new Error('Preview artifact must be inside its build directory');
      state.active = { root, realRoot, entry: real };
      return '/' + encodeURIComponent(path.basename(file)) + '?v=' + (++version);
    },
    async close() {
      server.closeAllConnections?.();
      if (server.listening) await new Promise(resolve => server.close(resolve));
    },
  };
}

async function serve(state, request, response) {
  const host = String(request.headers.host || '').trim().toLowerCase();
  if (host !== '127.0.0.1:' + state.port && host !== 'localhost:' + state.port && !state.hosts.has(host))
    return fail(response, 403, 'Unexpected host');
  if (request.method !== 'GET' && request.method !== 'HEAD')
    return fail(response, 405, 'Preview serves GET requests', 'GET, HEAD');
  const active = state.active;
  if (!active) return fail(response, 503, 'No preview build is active');
  let pathname;
  try { pathname = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname); }
  catch { return fail(response, 400, 'Bad request path'); }
  if (pathname.includes('\0')) return fail(response, 400, 'Bad request path');
  const file = path.resolve(active.root, '.' + pathname);
  const lexical = path.relative(active.root, file);
  if (!lexical) return fail(response, 404, 'No such build file');
  if (lexical.startsWith('..') || path.isAbsolute(lexical))
    return fail(response, 403, 'Outside the active build directory');
  let real;
  try { real = await fs.realpath(file); }
  catch (error) { return fail(response, error.code === 'ENOENT' ? 404 : 403, 'No such build file'); }
  const inside = path.relative(active.realRoot, real);
  if (!inside || inside.startsWith('..') || path.isAbsolute(inside))
    return fail(response, inside ? 403 : 404, inside ? 'Outside the active build directory' : 'No such build file');
  let stats;
  try { stats = await fs.stat(real); }
  catch { return fail(response, 404, 'No such build file'); }
  if (!stats.isFile()) return fail(response, stats.isDirectory() ? 404 : 403,
    stats.isDirectory() ? 'No such build file' : 'Not a regular build file');
  const headers = { 'Content-Type': MIME[path.extname(real).toLowerCase()] || 'application/octet-stream',
    'Cache-Control': 'no-store' };
  return real === active.entry ? servePage(real, stats, headers, request, response)
    : streamFile(real, stats.size, headers, request, response);
}

// The generated page can be many megabytes: splice the frame style into a
// bounded head and stream the rest untouched instead of buffering it all.
async function servePage(real, stats, headers, request, response) {
  const handle = await fs.open(real, 'r');
  try {
    const head = Buffer.alloc(Math.min(stats.size, HEAD_BYTES));
    let read = 0;
    while (read < head.length) {
      const chunk = await handle.read(head, read, head.length - read, read);
      if (!chunk.bytesRead) break;
      read += chunk.bytesRead;
    }
    const at = /<\/head>/i.exec(head.subarray(0, read).toString('latin1'))?.index;
    if (at === undefined) return streamHandle(handle, stats.size, headers, request, response);
    const style = Buffer.from('<style>' + FRAME_STYLE + '</style>', 'utf8');
    headers['Content-Length'] = style.length + stats.size;
    response.writeHead(200, headers);
    if (request.method !== 'GET') { await handle.close(); return void response.end(); }
    response.write(head.subarray(0, at));
    response.write(style);
    response.write(head.subarray(at, read));
    pipeline(handle.createReadStream({ start: read }), response, () => {});
  } catch (error) {
    await handle.close().catch(() => {});
    throw error;
  }
}

async function streamFile(real, size, headers, request, response) {
  streamHandle(await fs.open(real, 'r'), size, headers, request, response);
}

function streamHandle(handle, size, headers, request, response) {
  headers['Content-Length'] = size;
  response.writeHead(200, headers);
  if (request.method !== 'GET') { handle.close().catch(() => {}); return void response.end(); }
  pipeline(handle.createReadStream(), response, () => {});
}

function fail(response, code, message, allow) {
  if (response.headersSent || response.writableEnded) { response.destroy(); return; }
  const body = message + '\n';
  const headers = { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body) };
  if (allow) headers.Allow = allow;
  response.writeHead(code, headers);
  response.end(body);
}

// The page fills its frame edge to edge and lets the editor's theme show
// through wherever the app draws nothing. Kryon's empty controls strip is
// hidden and its canvas takes the room it held; a page that fills the strip
// keeps it.
const FRAME_STYLE = 'html,body{margin:0;padding:0;overflow:hidden;background:transparent!important}' +
  '#zx-controls:empty{display:none}#zx-controls:empty+#canvas-frame{height:100%}' +
  'canvas{margin:0;padding:0;border:0}';

module.exports = { startPreviewServer, FRAME_STYLE };

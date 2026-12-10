'use strict';
const assert = require('node:assert/strict');
const {execFile} = require('node:child_process');
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vscode = require('vscode');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function until(predicate, timeout, message) {
  const limit = Date.now() + timeout;
  for (;;) {
    if (await predicate()) return;
    if (Date.now() > limit) throw new Error('timeout: ' + message);
    await sleep(500);
  }
}

function previewStorage(user, entry) {
  const hash = createHash('sha256').update(entry).digest('hex').slice(0, 16);
  return path.join(user, 'User', 'globalStorage', 'ziranlang.ziran', 'build', hash);
}

async function run() {
  const entry = process.env.ZIRAN_TEST_ENTRY;
  const compiler = process.env.ZIRAN_TEST_COMPILER;
  const mode = process.env.ZIRAN_TEST_MODE;
  const user = process.env.ZIRAN_TEST_USER_DATA;
  assert.ok(entry && compiler && mode && user, 'ZIRAN_TEST_ENTRY, ZIRAN_TEST_COMPILER, ZIRAN_TEST_MODE and ZIRAN_TEST_USER_DATA are required');

  const extension = vscode.extensions.getExtension('ziranlang.ziran');
  assert.ok(extension, 'the Ziran extension is not present');
  await extension.activate();
  assert.ok(extension.isActive, 'the Ziran extension did not activate');

  const storage = previewStorage(user, entry);
  fs.rmSync(storage, {recursive: true, force: true});

  if (mode === 'preview') {
    await vscode.commands.executeCommand('ziran.preview', vscode.Uri.file(entry));
    await until(() => fs.existsSync(path.join(storage, 'index.html')) && fs.existsSync(path.join(storage, 'index-web.zx')),
      300000, 'the preview build output did not appear in ' + storage);
    const html = fs.readFileSync(path.join(storage, 'index.html'), 'utf8');
    assert.match(html, /src="\.\/index\.js"/, 'the preview html does not load the built app');
    return;
  }
  if (mode === 'missing-provider') {
    await vscode.commands.executeCommand('ziran.preview', vscode.Uri.file(entry));
    let appeared = false;
    try {
      await until(() => fs.existsSync(path.join(storage, 'index.html')), 15000,
        'preview output appeared while the web provider is missing');
      appeared = true;
    } catch {}
    assert.ok(!appeared, 'the Lua preview published output although the love web provider is missing');
    const stem = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ziran-lua-probe-')), 'index');
    await new Promise(resolve => execFile(compiler, ['build', entry, '--target', 'web', '-o', stem],
      (error, stdout, stderr) => {
        assert.ok(error, 'the Lua web build unexpectedly succeeded while the love web provider is missing');
        assert.match(String(stderr), /native module lua has no web provider/);
        resolve();
      }));
    return;
  }
  if (mode === 'unsupported-c99') {
    await vscode.commands.executeCommand('ziran.preview', vscode.Uri.file(entry));
    let appeared = false;
    try {
      await until(() => fs.existsSync(path.join(storage, 'index.html')), 15000,
        'preview output appeared while the compiler cannot compile C99');
      appeared = true;
    } catch {}
    assert.ok(!appeared, 'the C99 entry published preview output although the compiler cannot compile C99 yet');
    const stem = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ziran-c99-probe-')), 'index');
    await new Promise(resolve => execFile(compiler, ['build', entry, '--target', 'web', '-o', stem],
      (error, stdout, stderr) => {
        assert.ok(error, 'the C99 web build unexpectedly succeeded');
        assert.match(String(stderr), /unsupported expression/,
          'the compiler diagnostic for C99 sources changed; replace this fixture with a real C99 preview');
        resolve();
      }));
    return;
  }
  throw new Error('unknown ZIRAN_TEST_MODE: ' + mode);
}

module.exports = {run};

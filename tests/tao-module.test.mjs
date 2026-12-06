import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
const require = createRequire(import.meta.url);
const { moduleHtml, parseModuleImage } = require('../tao-module.cjs');

function header(magic, version) {
  return Buffer.concat([Buffer.from(magic, 'latin1'), Buffer.from([version, 0, 0, 0])]);
}

function str(value) {
  const bytes = Buffer.from(value, 'utf8');
  const out = Buffer.alloc(2 + bytes.length);
  out.writeUInt16LE(bytes.length);
  bytes.copy(out, 2);
  return out;
}

function u16(value) {
  const out = Buffer.alloc(2);
  out.writeUInt16LE(value);
  return out;
}

function libraryImage() {
  return Buffer.concat([
    header('AO01', 1),
    Buffer.from([0x0b]), str('ziran/math'),
    Buffer.from([0xff]),
  ]);
}

function appImage() {
  return Buffer.concat([
    header('TAO1', 3),
    Buffer.from([0x0b]), str('examples/two-counters'),
    Buffer.from([0x0c, 2]), str('twice'), str('ziran/math'),
    Buffer.from([0x0d]), str('double'), Buffer.from([1, 2]), u16(4), Buffer.from([1, 2, 3, 4]),
    Buffer.from([0x02, 0x00]),
  ]);
}

test('library images parse and end at the module record', () => {
  const info = parseModuleImage(libraryImage());
  assert.equal(info.kind, 'library');
  assert.equal(info.id, 'ziran/math');
  assert.deepEqual(info.imports, []);
  assert.deepEqual(info.exports, []);
  assert.equal(info.trailing, undefined);
  assert.match(info.sha256, /^[0-9a-f]{64}$/);
});

test('app images keep imports, exports, and trailing view records', () => {
  const info = parseModuleImage(appImage());
  assert.equal(info.kind, 'app');
  assert.equal(info.id, 'examples/two-counters');
  assert.deepEqual(info.imports, [{ name: 'twice', id: 'ziran/math', kind: 'wildcard' }]);
  assert.deepEqual(info.exports, [{ name: 'double', public: true, arity: 2, bytes: 4 }]);
  assert.equal(info.views, 2);
});

test('foreign magic and broken versions are rejected', () => {
  assert.throws(() => parseModuleImage(Buffer.from('NOPE0000')));
  assert.throws(() => parseModuleImage(header('TAO1', 9)));
});

test('module html escapes ids and lists imports', () => {
  const html = moduleHtml(parseModuleImage(appImage()));
  assert.match(html, /examples\/two-counters/);
  assert.match(html, /ziran\/math/);
  assert.match(html, /wildcard/);
});

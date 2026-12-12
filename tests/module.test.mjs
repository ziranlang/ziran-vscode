import assert from "node:assert/strict";
import Module, { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url),
  original = Module._resolveFilename;
Module._resolveFilename = function (name, ...rest) {
  return name === "vscode" ? "vscode-mock" : original.call(this, name, ...rest);
};
require.cache["vscode-mock"] = {
  id: "vscode-mock",
  filename: "vscode-mock",
  loaded: true,
  exports: {}
};
const { moduleHtml } = require("../src/module.js");
test("module view displays ZX identities and values independently of interface declarations", () => {
  const html = moduleHtml({
    root: 0,
    size: 124,
    functions: 3,
    entry: -1,
    view: 0,
    sha256: "0123",
    services: ["http"],
    modules: [
      {
        id: "ui.ts",
        identity: "ui.zx",
        nativeBindings: ["love.ui.back"],
        exports: [{ name: "back", type: "() => boolean", kind: "function", slot: 0 }]
      }
    ]
  });
  assert.match(html, /ui.zx/);
  assert.match(html, /back/);
  assert.match(html, /3 functions/);
  assert.match(html, /http/);
  assert.match(html, /C host bindings/);
  assert.match(html, /love.ui.back/);
  assert.ok(!html.includes("ui.ts"));
  assert.ok(!html.includes("=&gt;"));
});
test("module identities, exports and host bindings cannot inject HTML", () => {
  const html = moduleHtml({
    root: 0,
    size: 1,
    functions: 0,
    entry: -1,
    view: -1,
    sha256: "hash",
    services: [],
    modules: [
      {
        id: "<script>bad</script>",
        identity: "<script>bad</script>",
        nativeBindings: ["<b>native</b>"],
        exports: [{ name: "<img>", kind: "<b>number</b>", slot: 0 }]
      }
    ]
  });
  assert.ok(!html.includes("<script>"));
  assert.ok(!html.includes("<img>"));
  assert.match(html, /&lt;b&gt;number/);
});

const { randomBytes } = require("node:crypto");
const vscode = require("vscode");
const { escapeHtml: escape } = require("./diagnostics");
const { moduleIdentity, moduleOrigin } = require("./module-info");

function count(value, noun) {
  return `${escape(value)} ${noun}${value === 1 ? "" : "s"}`;
}

function table(headings, rows) {
  const header = headings.map((name) => `<th scope="col">${name}</th>`).join("");
  return `<div class="scroll"><table><thead><tr>${header}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
}

function address({ offset, size }) {
  if (!Number.isSafeInteger(offset) || !size) {
    return "—";
  }
  const hex = offset.toString(16).toUpperCase().padStart(8, "0");
  return `<button class="address" data-offset="${offset}" title="Show in hex editor">0x${hex}</button>`;
}

function exportList(module, index, info, file) {
  const root = index === info.root;
  const rows = module.exports.map((value) => {
    const labels = [];
    if (root && value.slot === info.entry) {
      labels.push("Program");
    }
    if (root && value.slot === info.view) {
      labels.push("UI");
    }
    return `<tr><td>${escape(value.slot ?? "—")} ${labels.join(" · ")}</td>
      <td><code>${escape(value.name)}</code></td><td>${escape(value.kind)}</td></tr>`;
  });
  const bindings = module.nativeBindings.map((name) => `<code>${escape(name)}</code>`);
  return `<details${root ? " open" : ""}>
    <summary>${root ? "Root module" : "Dependency"} · <code>${escape(moduleIdentity(info, index, file))}</code></summary>
    <p>${escape(moduleOrigin(module))}</p>
    <p>${count(rows.length, "export")} · ${count(module.slots, "global slot")} · Initializer #${escape(module.init)}
      · Record ${address(module)} (${escape(module.size)} bytes)</p>
    ${rows.length ? table(["Slot", "Export", "ZX value kind"], rows) : ""}
    ${bindings.length ? `<h3>C host bindings</h3><p>${bindings.join(", ")}</p>` : ""}
  </details>`;
}

function moduleHtml(info, file) {
  const root = info.modules[info.root];
  const slot = (index) =>
    index < 0 ? `none (${escape(index)})` : `slot ${escape(index)}`;
  const sectionRows = (info.sections || []).map(
    (section) =>
      `<tr><td>${escape(section.name)}</td><td>${address(section)}</td><td>${escape(section.size)}</td></tr>`
  );
  const resources = (info.resources || []).map(
    (resource, index) =>
      `<tr><td>${index}</td><td><code>${escape(resource.mime)}</code></td><td>${address(resource)}</td><td>${escape(resource.size)}</td></tr>`
  );
  const functions = (info.functionTable || []).map(
    (fn, index) =>
      `<tr><td>${index}</td><td><code>${escape(fn.name)}</code></td>
      <td>${escape(fn.parameters.join(", ") || "none")}</td><td>${escape(fn.result)}</td>
      <td><code>${escape(moduleIdentity(info, fn.module, file))}</code></td>
      <td>${escape(fn.instructions)}</td><td>${escape(fn.captures)}</td><td>${escape(fn.locals)}</td>
      <td>${escape(fn.registers)}</td><td>${address(fn)}</td><td>${escape(fn.size)}</td></tr>`
  );
  const modules = info.modules.map((module, index) => ({ module, index }));
  const dependencies = modules
    .filter(({ index }) => index !== info.root)
    .sort((a, b) => a.module.identity.localeCompare(b.module.identity));
  const exports = info.modules.reduce((sum, module) => sum + module.exports.length, 0);
  return `<section id="overview">
    <h2>${root ? `<code>${escape(moduleIdentity(info, info.root, file))}</code>` : "Root module unavailable"}</h2>
    <p class="hint">ZX is language agnostic. Export kinds and function arguments describe ZX values.</p>
    <dl>
      <dt>Format</dt><dd>${escape(info.format)} · version ${escape(info.version)}</dd>
      <dt>Implementation</dt><dd>${root ? escape(moduleOrigin(root)) : "unavailable"}</dd>
      <dt>Program entry</dt><dd>${slot(info.entry)}</dd>
      <dt>UI entry</dt><dd>${slot(info.view)}</dd>
      <dt>Contents</dt><dd>${count(info.modules.length, "module")} · ${count(exports, "export")} · ${count(info.functions, "function")} · ${count(info.strings, "string")} · ${count(resources.length, "resource")}</dd>
      <dt>Services</dt><dd>${info.services.map((name) => `<code>${escape(name)}</code>`).join(", ") || "none"}</dd>
    </dl>
    <h2>Image layout</h2>
    ${table(["Section", "Hex offset", "Bytes"], sectionRows)}
    ${resources.length ? `<h2>Resource payloads</h2>${table(["#", "MIME type", "Hex offset", "Bytes"], resources)}` : ""}
  </section>
  <section id="exports" hidden>
    ${root ? exportList(root, info.root, info, file) : ""}
    ${dependencies.length ? `<h2>Dependencies</h2>${dependencies.map(({ module, index }) => exportList(module, index, info, file)).join("")}` : ""}
  </section>
  <section id="functions" hidden>
    <h2>Compiled functions</h2>
    ${table(["#", "Function", "ZX arguments", "ZX result", "Module", "Instructions", "Captures", "Locals", "Registers", "Hex offset", "Bytes"], functions)}
  </section>`;
}

function editorHtml(webview, root, file, pageSize) {
  const nonce = randomBytes(16).toString("hex");
  const uri = (name) => escape(webview.asWebviewUri(vscode.Uri.joinPath(root, name)));
  return `<!doctype html><html lang="en"><head>
    <meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}'">
    <link rel="stylesheet" href="${uri("module.css")}">
    <script nonce="${nonce}" src="${uri("module-editor.js")}" defer></script>
  </head><body>
    <header>
      <h1>${escape(file)} <span id="size"></span></h1>
      <div class="digest">SHA-256 <code id="hash"></code></div>
    </header>
    <nav aria-label="ZX image">
      <button data-view="overview">Overview</button>
      <button data-view="exports">Modules &amp; exports</button>
      <button data-view="functions">Functions</button>
      <button data-view="hex">Hex editor</button>
    </nav>
    <p id="status" role="status">Inspecting ZX image…</p>
    <main id="inspection"></main>
    <section id="hex" data-page-size="${pageSize}" hidden>
      <div class="toolbar">
        <form id="jump"><label>Hex offset <input id="offset" spellcheck="false" placeholder="0x00000000" size="12" required></label><button>Go</button></form>
        <div class="pager"><button id="previous">Previous</button><span id="position"></span><button id="next">Next</button></div>
      </div>
      <div class="scroll"><div id="grid" role="group" aria-label="Hex bytes"></div></div>
      <p id="selection" role="status"></p>
      <p class="hint">Select a byte and type two hex digits to replace it. Use the arrow keys to move and Esc to cancel a digit. Use the editor’s Undo, Redo, Save or Save As commands. Editing can invalidate the image.</p>
    </section>
  </body></html>`;
}

module.exports = { moduleHtml, editorHtml };

const { randomBytes } = require("node:crypto");
const vscode = require("vscode");
const { escapeHtml: escape } = require("./diagnostics");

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

function exportList(module, index, info) {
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
      <td><code>${escape(value.name)}</code></td><td>${escape(value.kind ?? "—")}</td>
      <td><code>${escape(value.type)}</code></td></tr>`;
  });
  return `<article>
    <h2>${root ? "Root module" : "Module"} #${index} · <code>${escape(module.id)}</code></h2>
    <p>${count(rows.length, "export")} · ${count(module.slots, "global slot")} · Initializer #${escape(module.init)}
      · Record ${address(module)} (${escape(module.size)} bytes)</p>
    ${rows.length ? table(["Slot", "Export", "Kind", "Type"], rows) : ""}
  </article>`;
}

function moduleHtml(info) {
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
      `<tr><td>${index}</td><td><code>${escape(fn.name)}(${fn.parameters.map(escape).join(", ")}) → ${escape(fn.result)}</code></td>
      <td>#${escape(fn.module)} · ${escape(info.modules[fn.module].id)}</td>
      <td>${escape(fn.instructions)}</td><td>${escape(fn.captures)}</td><td>${escape(fn.locals)}</td>
      <td>${escape(fn.registers)}</td><td>${address(fn)}</td><td>${escape(fn.size)}</td></tr>`
  );
  const modules = info.modules.map((module, index) => exportList(module, index, info));
  const exports = info.modules.reduce((sum, module) => sum + module.exports.length, 0);
  return `<section id="overview">
    <h2>Root module ${root ? `#${escape(info.root)} · <code>${escape(root.id)}</code>` : "unavailable"}</h2>
    <p class="hint">Module IDs can retain the original source filename even when the source text is absent.</p>
    <dl>
      <dt>Format</dt><dd>${escape(info.format)} · version ${escape(info.version)}</dd>
      <dt>Program entry</dt><dd>${slot(info.entry)}</dd>
      <dt>UI entry</dt><dd>${slot(info.view)}</dd>
      <dt>Contents</dt><dd>${count(info.modules.length, "module")} · ${count(exports, "export")} · ${count(info.functions, "function")} · ${count(info.strings, "string")} · ${count(resources.length, "resource")}</dd>
      <dt>Services</dt><dd>${info.services.map((name) => `<code>${escape(name)}</code>`).join(", ") || "none"}</dd>
    </dl>
    <h2>Image layout</h2>
    ${table(["Section", "Hex offset", "Bytes"], sectionRows)}
    ${resources.length ? `<h2>Resource payloads</h2>${table(["#", "MIME type", "Hex offset", "Bytes"], resources)}` : ""}
  </section>
  <section id="exports" hidden>${modules.join("")}</section>
  <section id="functions" hidden>
    <h2>Compiled functions</h2>
    ${table(["#", "Function", "Module", "Instructions", "Captures", "Locals", "Registers", "Hex offset", "Bytes"], functions)}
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
